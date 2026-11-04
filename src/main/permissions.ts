export interface MediaPermissionDetails {
  isMainFrame: boolean;
  requestingUrl?: string;
  mediaTypes?: readonly string[];
  mediaType?: string;
}

export function isAllowedMicrophoneRequest(
  permission: string,
  details: MediaPermissionDetails,
  rendererUrl: string,
): boolean {
  if (permission !== 'media' || !details.isMainFrame) return false;
  if (!details.requestingUrl || details.requestingUrl !== rendererUrl) return false;
  if (!details.mediaTypes?.length) return false;
  return details.mediaTypes.every((type) => type === 'audio');
}

export function isAllowedMicrophoneCheck(
  permission: string,
  details: MediaPermissionDetails,
  rendererUrl: string,
): boolean {
  return permission === 'media' &&
    details.isMainFrame &&
    details.requestingUrl === rendererUrl &&
    details.mediaType === 'audio';
}
