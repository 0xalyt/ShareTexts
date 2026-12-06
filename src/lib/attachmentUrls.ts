const attachments = new Map<string, Blob>();

export function createAttachmentUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  attachments.set(url, blob);
  return url;
}

export function revokeAttachmentUrl(url: string) {
  attachments.delete(url);
  URL.revokeObjectURL(url);
}

export function attachmentShareData(url: string, name: string, type: string): ShareData | null {
  // Using the local blob directly keeps the share in the click's user gesture.
  const blob = attachments.get(url);
  return blob ? { files: [new File([blob], name, { type: type || blob.type })] } : null;
}
