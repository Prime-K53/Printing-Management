import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/uploadApi', () => ({
  uploadApi: {
    listUploads: vi.fn(),
    transcribe: vi.fn(),
    getTranscription: vi.fn(),
    redesign: vi.fn(),
    getRedesign: vi.fn(),
    exportHtml: vi.fn(),
    exportJson: vi.fn(),
    exportPdf: vi.fn(),
    exportDocx: vi.fn(),
    exportBlob: vi.fn(),
    updateRedesign: vi.fn(),
    exportWithSpec: vi.fn(),
    getPolicy: vi.fn(),
    validateFile: vi.fn(),
    uploadFile: vi.fn(),
    uploadFiles: vi.fn(),
  },
  UPLOAD_ACCEPT:
    'application/pdf,image/png,image/jpeg,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.png,.jpg,.jpeg,.doc,.docx',
  UPLOAD_MAX_BYTES: 10 * 1024 * 1024,
}));

vi.mock('../../../services/http', () => ({ downloadBlob: vi.fn() }));

import { TranscriptionChatWorkspace } from './TranscriptionChatWorkspace';
import { uploadApi } from '../../../services/uploadApi';

const listUploads = uploadApi.listUploads as unknown as ReturnType<typeof vi.fn>;
const transcribe = uploadApi.transcribe as unknown as ReturnType<typeof vi.fn>;
const redesign = uploadApi.redesign as unknown as ReturnType<typeof vi.fn>;
const validateFile = uploadApi.validateFile as unknown as ReturnType<typeof vi.fn>;
const uploadFiles = uploadApi.uploadFiles as unknown as ReturnType<typeof vi.fn>;
const exportWithSpec = uploadApi.exportWithSpec as unknown as ReturnType<typeof vi.fn>;
const updateRedesign = uploadApi.updateRedesign as unknown as ReturnType<typeof vi.fn>;

const vaultUploads = [
  {
    storedFileId: 1,
    originalName: 'exam.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: 100,
    createdAt: '2026-12-03T10:00:00.000Z',
  },
  {
    storedFileId: 2,
    originalName: 'design.pdf',
    contentType: 'application/pdf',
    sizeBytes: 200,
    createdAt: '2026-12-03T10:01:00.000Z',
  },
];

const transcription = {
  id: '42',
  uploadId: 1,
  format: 'docx',
  status: 'needs_review',
  model: 'stub',
  createdAt: '2026-12-03T10:02:00.000Z',
  result: {
    rawText: 'Q1: Solve for x.',
    blocks: [{ section: 'Question 1', text: 'Solve for x.', confidence: 0.9 }],
    confidence: 0.9,
    warnings: ['Low confidence — please review the text.'],
    metadata: { detectedFormat: 'docx', model: 'stub', promptVersion: 'v1' },
  },
};

function makeRedesign() {
  const spec = {
    title: 'Grade 10 Mathematics',
    subject: 'Mathematics',
    grade: 'Grade 10',
    durationMinutes: 90,
    header: {
      institution: 'Academy',
      examName: 'Term 1',
      term: 'Term 1',
      year: '2026',
      candidateName: true,
      candidateNumber: true,
    },
    instructions: ['Answer all.'],
    sections: [
      {
        number: 1,
        title: 'Section A',
        instructions: null,
        marks: 2,
        questions: [
          { number: '1.1', text: 'Simplify 2x + 3x.', marks: 2, type: 'short', answerLines: 2, answerSpaceMm: 20 },
        ],
      },
    ],
    totalMarks: 2,
    typography: {
      fontFamily: 'Arial',
      fontSizePt: 11,
      lineHeight: 1.4,
      headingSizePt: 16,
      questionSpacingPt: 6,
      sectionSpacingPt: 12,
    },
    pageBreaks: { beforeSections: true, questionsPerPage: 0 },
    warnings: [],
    metadata: {
      preset: 'standard',
      model: 'stub',
      promptVersion: 'v1',
      sourceTranscriptionId: 42,
      needsReview: true,
      reference: null,
    },
  };
  return {
    id: '7',
    transcriptionId: 42,
    title: 'Grade 10 Mathematics',
    totalMarks: 2,
    status: 'needs_review',
    model: 'stub',
    createdAt: '2026-12-03T10:03:00.000Z',
    renderedHtml: '<!doctype html><html></html>',
    warnings: ['Low confidence — please review the text.'],
    spec,
  };
}

describe('TranscriptionChatWorkspace', () => {
  beforeEach(() => {
    listUploads.mockReset();
    transcribe.mockReset();
    redesign.mockReset();
    validateFile.mockReset();
    uploadFiles.mockReset();
    exportWithSpec.mockReset();
    updateRedesign.mockReset();
    listUploads.mockResolvedValue(vaultUploads);
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  it('attaches a DOCX target + PDF reference from the vault and runs a combined prompt', async () => {
    transcribe.mockResolvedValue(transcription);
    redesign.mockResolvedValue(makeRedesign());
    exportWithSpec.mockImplementation(async (_id: number, format: string) =>
      format === 'json' ? makeRedesign() : new Blob(['x'], { type: format })
    );
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    render(<TranscriptionChatWorkspace />);
    await waitFor(() => expect(listUploads).toHaveBeenCalled());

    const vault = screen.getByLabelText('Vault upload') as HTMLSelectElement;
    fireEvent.change(vault, { target: { value: '1' } });
    fireEvent.change(vault, { target: { value: '2' } });

    const msg = screen.getByLabelText('Message');
    fireEvent.change(msg, {
      target: { value: 'transcribe and redesign the Word doc to match the PDF design' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/ }));

    await screen.findByText(/Q1: Solve for x/i);
    expect(transcribe).toHaveBeenCalledWith(1);
    expect(redesign).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ referenceUploadId: 2 })
    );

    await screen.findAllByText('Grade 10 Mathematics');
    expect(screen.getByText(/Section A/)).toBeInTheDocument();
    expect(screen.getAllByText(/Needs review/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /^PDF$/ }));
    expect(exportWithSpec).toHaveBeenCalledWith(
      7,
      'pdf',
      expect.objectContaining({ totalMarks: 2 }),
      false
    );

    fireEvent.click(screen.getByRole('button', { name: /^DOCX$/ }));
    expect(exportWithSpec).toHaveBeenCalledWith(
      7,
      'docx',
      expect.objectContaining({ totalMarks: 2 }),
      false
    );

    fireEvent.click(screen.getByRole('button', { name: /^Print$/ }));
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith('blob:mock', '_blank', 'noopener,noreferrer')
    );

    openSpy.mockRestore();
  });

  it('uploads a new DOCX + PDF from the composer and auto-assigns roles', async () => {
    validateFile.mockResolvedValue({
      ok: true,
      format: 'docx',
      sizeBytes: 10,
      maxSizeBytes: 10 * 1024 * 1024,
      code: 'UPLOAD_OK',
      message: 'validated',
    });
    uploadFiles
      .mockResolvedValueOnce([
        { attachmentId: 1, fileId: 11, originalName: 'a.docx', sha256Hex: '', format: 'docx' },
      ])
      .mockResolvedValueOnce([
        { attachmentId: 2, fileId: 12, originalName: 'b.pdf', sha256Hex: '', format: 'pdf' },
      ]);
    transcribe.mockResolvedValue(transcription);
    redesign.mockResolvedValue(makeRedesign());

    const { container } = render(<TranscriptionChatWorkspace />);
    await waitFor(() => expect(listUploads).toHaveBeenCalled());

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['PK'], 'a.docx', {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          }),
          new File(['%PDF-1.7'], 'b.pdf', { type: 'application/pdf' }),
        ],
      },
    });
    await waitFor(() => expect(validateFile).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'transcribe and redesign to match' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/ }));

    await waitFor(() => expect(uploadFiles).toHaveBeenCalledTimes(2));
    await screen.findByText(/Q1: Solve for x/i);
    expect(transcribe).toHaveBeenCalledWith(11);
    expect(redesign).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ referenceUploadId: 12 })
    );
  });

  it('edits marks inline with live totals and saves', async () => {
    transcribe.mockResolvedValue(transcription);
    redesign.mockResolvedValue(makeRedesign());
    const saved = makeRedesign();
    saved.spec = {
      ...saved.spec,
      totalMarks: 5,
      sections: [
        {
          ...saved.spec.sections[0],
          marks: 5,
          questions: [{ ...saved.spec.sections[0].questions[0], marks: 5 }],
        },
      ],
    };
    updateRedesign.mockResolvedValue(saved);

    render(<TranscriptionChatWorkspace />);
    await waitFor(() => expect(listUploads).toHaveBeenCalled());

    const vault = screen.getByLabelText('Vault upload') as HTMLSelectElement;
    fireEvent.change(vault, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'transcribe and redesign' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/ }));

    await screen.findByText(/Q1: Solve for x/i);
    await screen.findAllByText('Grade 10 Mathematics');

    fireEvent.click(screen.getByRole('button', { name: /Edit \/ Review/i }));
    fireEvent.change(screen.getByLabelText('Question 1.1 marks'), { target: { value: '5' } });
    await waitFor(() => expect(screen.getAllByText(/Total marks: 5/).length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));
    await waitFor(() => expect(updateRedesign).toHaveBeenCalledWith(7, expect.any(Object), false));
  });
});