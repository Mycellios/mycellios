type ReviewStores = { playPackage?: string; appStoreId?: string };

export function productReviewStoreUrl(platform: string, { playPackage, appStoreId }: ReviewStores) {
  if (platform === "android" && playPackage && /^[a-z][\w]*(?:\.[a-z][\w]*)+$/i.test(playPackage)) {
    return `https://play.google.com/store/apps/details?id=${encodeURIComponent(playPackage)}`;
  }
  if (platform === "ios" && appStoreId && /^\d+$/.test(appStoreId)) {
    return `https://apps.apple.com/app/id${appStoreId}?action=write-review`;
  }
  return null;
}

export function productReviewFeedbackUrl(ratingMessage = "") {
  const body = ratingMessage ? ratingMessage + "\r\n\r\n" : "";
  return `mailto:hello@mycellios.com?subject=Mycellios%20feedback&body=${encodeURIComponent(body)}`;
}

export const PRODUCT_REVIEW_SHARE_URL =
  "https://twitter.com/intent/tweet?url=" + encodeURIComponent("https://mycellios.com/");

