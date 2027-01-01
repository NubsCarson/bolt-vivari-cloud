// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function buildPreviewTabUrl(previewUrl: string, userAgent: string): string {
  const isSafari = /AppleWebKit\/(?!.*Chrom(e|ium)\/)/.test(userAgent);
  const { pathname, search, hash } = new URL(previewUrl);
  return isSafari ? `/full-preview#${pathname}${search}${hash}` : previewUrl;
}
