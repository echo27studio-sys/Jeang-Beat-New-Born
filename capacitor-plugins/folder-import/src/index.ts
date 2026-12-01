import { registerPlugin } from '@capacitor/core';

export interface NativeAudioFileRef {
  name: string;
  uri: string;
  relativePath: string;
  mimeType: string;
  size: number;
}

export interface PickFolderResult {
  canceled: boolean;
  folderName?: string;
  files: NativeAudioFileRef[];
}

export interface JeangBeatFolderImportPlugin {
  pickFolder(): Promise<PickFolderResult>;
  readFile(options: { uri: string }): Promise<{ data: string }>;
}

export const JeangBeatFolderImport = registerPlugin<JeangBeatFolderImportPlugin>(
  'JeangBeatFolderImport'
);
