import { SETTINGS_REGISTRY, SETTINGS_FLAT, searchSettings, duplicateReaders, type SettingsDestination } from '../config/settingsRegistry';

/**
 * Read-only configuration access (Stage 1B).
 * Delegates to existing authoritative services; introduces NO persistence/writers.
 */
export const settingsConfigService = {
  registry: () => SETTINGS_REGISTRY,
  flat: () => SETTINGS_FLAT,
  search: searchSettings,
  duplicateReaders,
  getDestination: (label: string): SettingsDestination | undefined =>
    SETTINGS_FLAT.find(d => d.label === label),
  canRead: (permission: string, hasPermission: (p: string) => boolean): boolean =>
    hasPermission(permission),
};

export type { SettingsDestination };