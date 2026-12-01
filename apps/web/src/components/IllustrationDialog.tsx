import { useRef } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";

type NaturalSize = { width: number; height: number };

/**
 * A chat illustration fitted to the dialog body, in pure CSS. The image box is `h-full w-full`
 * with a min-width and min-height of its natural size, so each side is max(natural, available);
 * `object-contain` then draws it at min(boxW/natW, boxH/natH), which is never below 1. A diagram
 * that fits the window scales up as far as its limiting side allows and keeps its aspect ratio;
 * one larger than the window shows at natural size and the body scrolls. Resizing re-fits it.
 *
 * `h-full` only works because the body has a definite `h-[calc(…)]`: with just a `max-h` the
 * image falls back to its minimum size and stops scaling up.
 *
 * The image is the same data URL `<img>` as inline; the SVG never becomes markup.
 */
export function IllustrationFullSize({
  url,
  alt,
  natural,
}: {
  url: string;
  alt: string;
  natural: NaturalSize;
}) {
  return (
    <div className="box-border h-[calc(100vh_-_160px_-_var(--bw-titlebar-h))] overflow-auto bg-code p-3">
      <img
        src={url}
        alt={alt}
        className="block h-full w-full max-w-none object-contain"
        style={{ minWidth: `${natural.width}px`, minHeight: `${natural.height}px` }}
      />
    </div>
  );
}

/** "See full size" for a chat illustration: as large as the window allows; Esc or Close closes. */
export function IllustrationDialog({
  url,
  alt,
  natural,
  onClose,
}: {
  url: string;
  alt: string;
  natural: NaturalSize;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="w-[calc(100vw_-_32px)] max-w-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          closeRef.current?.focus();
        }}
      >
        <div className="flex flex-col gap-3 px-5 pt-[18px] pb-4">
          <DialogTitle>{alt}</DialogTitle>
          <DialogDescription className="sr-only">
            The illustration fitted to the window. Scroll to see all of it when it is larger than
            the window.
          </DialogDescription>
          <IllustrationFullSize url={url} alt={alt} natural={natural} />
        </div>
        <DialogFooter>
          <Button ref={closeRef} variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
