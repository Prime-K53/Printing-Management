import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type RemoteReplicationStatus = 'unconfigured' | 'verified' | 'failed' | 'pending';

export interface EncryptedBackupEnvelope {
  version: 1;
  algorithm: 'aes-256-gcm';
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
  plaintextSha256: string;
  encryptedSha256: string;
}

export interface RemoteUploadRequest {
  fileName: string;
  encryptedBuffer: Buffer;
  encryptedSha256: string;
  plaintextSha256: string;
  metadata: {
    scope: 'full' | 'tenant';
    format: 'pglite-tar' | 'tenant-json';
    createdAt: string;
    schemaMigrationVersion: string | null;
    attachmentsFileCount: number;
  };
}

export interface RemoteUploadResult {
  ok: boolean;
  provider: string;
  remoteKey: string | null;
  verifiedSha256: string | null;
  error: string | null;
}

export interface BackupRemoteAdapter {
  readonly provider: string;
  readonly configured: boolean;
  uploadAndVerify(req: RemoteUploadRequest): Promise<RemoteUploadResult>;
  download?(remoteKey: string): Promise<Buffer | null>;
  verifyRemoteObject?(remoteKey: string): Promise<{ ok: boolean; sha256: string | null; error: string | null }>;
}

function deriveEncryptionKey(rawKey: string): Buffer {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest();
}

function writeFileAtomicFsync(filePath: string, data: Buffer | string): void {
  const tmpPath = `${filePath}.part.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    if (typeof data === 'string') {
      fs.writeFileSync(fd, data, 'utf8');
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

/** Validates that a buffer is a well-formed AES-256-GCM envelope (never raw plaintext). */
export function isValidEncryptedEnvelope(buf: Buffer): boolean {
  try {
    const parsed = JSON.parse(buf.toString('utf8')) as Partial<EncryptedBackupEnvelope>;
    return (
      parsed?.version === 1 &&
      parsed?.algorithm === 'aes-256-gcm' &&
      typeof parsed.ivBase64 === 'string' &&
      parsed.ivBase64.length >= 12 &&
      typeof parsed.authTagBase64 === 'string' &&
      parsed.authTagBase64.length >= 16 &&
      typeof parsed.ciphertextBase64 === 'string' &&
      typeof parsed.plaintextSha256 === 'string' &&
      /^[0-9a-f]{64}$/i.test(parsed.plaintextSha256) &&
      typeof parsed.encryptedSha256 === 'string' &&
      /^[0-9a-f]{64}$/i.test(parsed.encryptedSha256)
    );
  } catch {
    return false;
  }
}

/**
 * Encrypts a backup archive payload using authenticated AES-256-GCM before off-site transfer.
 * Requires a dedicated BACKUP_ENCRYPTION_KEY (>=32 characters).
 */
export function encryptBackupPayload(plaintext: Buffer, rawKey: string): {
  envelopeBuffer: Buffer;
  plaintextSha256: string;
  encryptedSha256: string;
} {
  const trimmed = String(rawKey || '').trim();
  if (trimmed.length < 32) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be at least 32 characters for encrypted backup replication.');
  }
  const key = deriveEncryptionKey(trimmed);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const plaintextSha256 = crypto.createHash('sha256').update(plaintext).digest('hex');
  const encryptedSha256 = crypto.createHash('sha256').update(ciphertext).digest('hex');

  const envelope: EncryptedBackupEnvelope = {
    version: 1,
    algorithm: 'aes-256-gcm',
    ivBase64: iv.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    plaintextSha256,
    encryptedSha256,
  };
  return {
    envelopeBuffer: Buffer.from(JSON.stringify(envelope), 'utf8'),
    plaintextSha256,
    encryptedSha256,
  };
}

/** Decrypts and verifies both ciphertext SHA-256 and plaintext SHA-256 of an encrypted backup envelope. */
export function decryptBackupPayload(envelopeBuffer: Buffer, rawKey: string): Buffer {
  const trimmed = String(rawKey || '').trim();
  if (trimmed.length < 32) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be at least 32 characters to decrypt a backup envelope.');
  }
  const envelope = JSON.parse(envelopeBuffer.toString('utf8')) as EncryptedBackupEnvelope;
  if (envelope?.version !== 1 || envelope?.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted backup envelope format.');
  }
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');
  const actualCipherSha = crypto.createHash('sha256').update(ciphertext).digest('hex');
  if (actualCipherSha !== envelope.encryptedSha256) {
    throw new Error('Encrypted backup ciphertext checksum mismatch.');
  }

  const key = deriveEncryptionKey(trimmed);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.ivBase64, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.authTagBase64, 'base64'));
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  const actualPlainSha = crypto.createHash('sha256').update(plaintext).digest('hex');
  if (actualPlainSha !== envelope.plaintextSha256) {
    throw new Error('Decrypted backup plaintext checksum mismatch.');
  }
  return plaintext;
}

/** Default honest adapter when no external backup destination has been configured by the operator. */
export class UnconfiguredRemoteAdapter implements BackupRemoteAdapter {
  readonly provider = 'unconfigured';
  readonly configured = false;

  async uploadAndVerify(): Promise<RemoteUploadResult> {
    return {
      ok: false,
      provider: this.provider,
      remoteKey: null,
      verifiedSha256: null,
      error: 'No external backup destination configured (set BACKUP_REMOTE_DIR or plug in a cloud BackupRemoteAdapter).',
    };
  }
}

/**
 * Provider-neutral filesystem vault adapter for replicating encrypted backup envelopes
 * to a separate mounted directory/volume (e.g. NFS/attached backup volume).
 * Clearly distinct from cloud object-storage replication.
 */
export class FilesystemVaultRemoteAdapter implements BackupRemoteAdapter {
  readonly provider = 'filesystem-vault';
  readonly configured = true;
  private readonly remoteDir: string;

  constructor(remoteDir: string) {
    this.remoteDir = path.resolve(remoteDir);
  }

  async uploadAndVerify(req: RemoteUploadRequest): Promise<RemoteUploadResult> {
    let stagedPath: string | null = null;
    try {
      // Refuse unencrypted plaintext payloads outright.
      if (!isValidEncryptedEnvelope(req.encryptedBuffer)) {
        return {
          ok: false,
          provider: this.provider,
          remoteKey: null,
          verifiedSha256: null,
          error: 'Refusing to upload unencrypted or malformed backup payload to remote vault.',
        };
      }

      const safeName = `${path.basename(req.fileName)}.enc`;
      const targetPath = path.resolve(this.remoteDir, safeName);
      if (!safeName || safeName === '.enc' || !targetPath.startsWith(this.remoteDir + path.sep)) {
        return {
          ok: false,
          provider: this.provider,
          remoteKey: null,
          verifiedSha256: null,
          error: 'Invalid remote backup target path.',
        };
      }

      fs.mkdirSync(this.remoteDir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(this.remoteDir, 0o700); } catch {}

      const expectedEnvelopeSha = crypto.createHash('sha256').update(req.encryptedBuffer).digest('hex');

      // Stage, fsync, and verify BEFORE replacing any existing target object.
      stagedPath = `${targetPath}.part.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      let fd: number | null = null;
      try {
        fd = fs.openSync(stagedPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
        fs.writeFileSync(fd, req.encryptedBuffer);
        fs.fsyncSync(fd);
      } finally {
        if (fd !== null) {
          try { fs.closeSync(fd); } catch {}
        }
      }
      const stagedSha = crypto.createHash('sha256').update(fs.readFileSync(stagedPath)).digest('hex');
      if (stagedSha !== expectedEnvelopeSha) {
        try { fs.unlinkSync(stagedPath); } catch {}
        stagedPath = null;
        return {
          ok: false,
          provider: this.provider,
          remoteKey: null,
          verifiedSha256: stagedSha,
          error: 'Staged remote transfer SHA-256 mismatch; existing remote object preserved.',
        };
      }

      fs.renameSync(stagedPath, targetPath);
      stagedPath = null;
      try { fs.chmodSync(targetPath, 0o600); } catch {}

      // Post-transfer integrity verification: re-read from final destination.
      const readBack = fs.readFileSync(targetPath);
      const readBackSha = crypto.createHash('sha256').update(readBack).digest('hex');
      if (readBackSha !== expectedEnvelopeSha) {
        return {
          ok: false,
          provider: this.provider,
          remoteKey: safeName,
          verifiedSha256: readBackSha,
          error: 'Post-transfer SHA-256 checksum mismatch at remote destination.',
        };
      }

      // Only write sidecar metadata atomically AFTER final object checksum passes.
      const metaPath = `${targetPath}.meta.json`;
      writeFileAtomicFsync(
        metaPath,
        JSON.stringify(
          {
            fileName: req.fileName,
            remoteKey: safeName,
            envelopeSha256: expectedEnvelopeSha,
            encryptedSha256: req.encryptedSha256,
            plaintextSha256: req.plaintextSha256,
            transferredAt: new Date().toISOString(),
            ...req.metadata,
          },
          null,
          2
        )
      );

      return {
        ok: true,
        provider: this.provider,
        remoteKey: safeName,
        verifiedSha256: readBackSha,
        error: null,
      };
    } catch (err: any) {
      if (stagedPath && fs.existsSync(stagedPath)) {
        try { fs.unlinkSync(stagedPath); } catch {}
      }
      return {
        ok: false,
        provider: this.provider,
        remoteKey: null,
        verifiedSha256: null,
        error: String(err?.message || err),
      };
    }
  }

  async download(remoteKey: string): Promise<Buffer | null> {
    const safeName = path.basename(remoteKey);
    const targetPath = path.resolve(this.remoteDir, safeName);
    if (!targetPath.startsWith(this.remoteDir + path.sep) || !fs.existsSync(targetPath)) {
      return null;
    }
    return fs.readFileSync(targetPath);
  }

  async verifyRemoteObject(remoteKey: string): Promise<{ ok: boolean; sha256: string | null; error: string | null }> {
    const safeName = path.basename(remoteKey);
    const targetPath = path.resolve(this.remoteDir, safeName);
    const metaPath = `${targetPath}.meta.json`;
    if (!targetPath.startsWith(this.remoteDir + path.sep) || !fs.existsSync(targetPath)) {
      return { ok: false, sha256: null, error: 'Remote object not found' };
    }
    if (!fs.existsSync(metaPath)) {
      return { ok: false, sha256: null, error: 'Remote object metadata sidecar missing' };
    }
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const actualSha = crypto.createHash('sha256').update(fs.readFileSync(targetPath)).digest('hex');
      if (!meta?.envelopeSha256 || actualSha !== meta.envelopeSha256) {
        return { ok: false, sha256: actualSha, error: 'Remote object SHA-256 mismatch' };
      }
      return { ok: true, sha256: actualSha, error: null };
    } catch (err: any) {
      return { ok: false, sha256: null, error: String(err?.message || err) };
    }
  }
}

export function resolveConfiguredRemoteAdapter(env: NodeJS.ProcessEnv = process.env): BackupRemoteAdapter {
  const remoteDir = (env.BACKUP_REMOTE_DIR || '').trim();
  const encKey = (env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (remoteDir && encKey.length >= 32) {
    return new FilesystemVaultRemoteAdapter(remoteDir);
  }
  return new UnconfiguredRemoteAdapter();
}
