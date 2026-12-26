declare module 'virtual:aw-sound-banks' {
  type Banks = typeof import('../../../assets/sounds/banks').banks;
  export type Bank = keyof Banks;
  export type Sample = Banks[Bank][number];
  export const urls: Record<Bank, { wav: string; flac?: string }>;
  export const samples: Record<Sample, { bank: Bank; offsetSeconds: number; durationSeconds: number }>;
  export const sampleRate: number;
}
