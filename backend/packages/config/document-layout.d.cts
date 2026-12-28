export type DocumentLayout={palette:"classic"|"ocean"|"forest";tagline:string;agencySignature:string;customerSignature:string};
export const documentLayoutSlug:"document-layout";
export const defaultDocumentLayout:DocumentLayout;
export function parseDocumentLayout(value:unknown):DocumentLayout;
export function documentLayoutPalette(value?:DocumentLayout):{header:string;accent:string;line:string};
