import { useLingui } from "@lingui/react/macro";
import { PRODUCT_REVIEW_SHARE_URL, productReviewFeedbackUrl, productReviewStoreUrl } from "@mycellios/contracts";
import {
  Button, buttonVariants, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@mycellios/ui-web";
import { Star } from "lucide-react";
import { useId, useState } from "react";
import { appPath } from "../lib/app-path";

const scores = [1, 2, 3, 4, 5] as const;
const playPackage = import.meta.env.VITE_MYCELLIOS_PLAY_PACKAGE ?? "";
const appStoreId = import.meta.env.VITE_MYCELLIOS_APP_STORE_ID ?? "";

export function ProductReviewDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const ratingName = useId();
  const [rating, setRating] = useState<number | null>(null);
  const userAgent = navigator.userAgent;
  const platform = /Android/i.test(userAgent) ? "android" : /iPhone|iPad|iPod/i.test(userAgent) ? "ios" : "web";
  const storeUrl = productReviewStoreUrl(platform, { playPackage, appStoreId });
  const feedbackUrl = productReviewFeedbackUrl(rating === null ? "" : t`My rating: ${rating}/5.`);

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-24px)] gap-5 overflow-y-auto sm:max-w-md">
        <DialogHeader className="text-start">
          <img src={appPath("/mycellios/mico.png")} alt="" className="mb-2 size-12 rounded-xl object-cover" />
          <DialogTitle>{t`Rate Mycellios`}</DialogTitle>
          <DialogDescription>{t`Tell us how Mycellios is working for you.`}</DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t`Private rating (optional)`}</legend>
          <div className="flex flex-wrap gap-1">
            {scores.map(score => (
              <label key={score} className="relative grid size-11 cursor-pointer place-items-center rounded-md has-[:focus-visible]:bg-accent">
                <input className="absolute inset-0 size-full cursor-pointer opacity-0" type="radio" name={ratingName} value={score}
                  aria-label={`${score}/5`} checked={rating === score} onChange={() => setRating(score)} />
                <Star aria-hidden className={rating !== null && score <= rating ? "pointer-events-none size-6 fill-primary text-primary" : "pointer-events-none size-6 text-muted-foreground"} />
              </label>
            ))}
          </div>
        </fieldset>
        <DialogFooter className="flex flex-col gap-2 sm:flex-col">
          {storeUrl ? <a href={storeUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "xl" })}>
            {platform === "android" ? t`Rate on Google Play` : t`Rate on the App Store`}
          </a> : null}
          <a href={feedbackUrl} className={buttonVariants({ size: "xl", variant: storeUrl ? "outline" : "default" })}>{t`Send feedback by email`}</a>
          <a href={PRODUCT_REVIEW_SHARE_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "xl", variant: "ghost" })}>{t`Share on X`}</a>
          <Button size="xl" variant="ghost" onClick={onClose}>{t`Not now`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

