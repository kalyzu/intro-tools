interface LocalFontData {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
  blob(): Promise<Blob>;
}

interface Window {
  queryLocalFonts?: (options?: { postscriptNames?: string[] }) => Promise<LocalFontData[]>;
}
