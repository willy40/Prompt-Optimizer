// The options of the preset picker, without DOM.

export const DEFAULT_PRESET_LABEL = 'Domyślny';

export interface PresetOption {
  /** The file name; empty for the default preset. */
  value: string;
  label: string;
}

/** The default first, then the files without their extension, unless that makes two rows look alike. */
export function presetOptions(names: string[]): PresetOption[] {
  const short = names.map((name) => name.replace(/(?<=.)\.(md|txt)$/i, ''));
  const count = new Map([[DEFAULT_PRESET_LABEL, 1]]);
  for (const label of short) count.set(label, (count.get(label) ?? 0) + 1);
  return [
    { value: '', label: DEFAULT_PRESET_LABEL },
    ...names.map((name, i) => ({ value: name, label: count.get(short[i]!)! > 1 ? name : short[i]! })),
  ];
}
