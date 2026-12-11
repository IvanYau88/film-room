/**
 * Files the page makes itself (a clip list, a map picture) are saved from a data URL: the link carries the file,
 * so there is nothing to free afterwards. An object URL would have to be revoked, and revoking it in the same
 * moment as the click cancels the download in some browsers.
 */
export function saveFile(fileName: string, dataUrl: string): void {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = fileName;
  link.click();
}

/** A data URL holding `text` as a file of the given type, in UTF-8. */
export function textDataUrl(text: string, type: string): string {
  return `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
}
