/**
 * What an overlay that decks are placed on does with more arrangements than it
 * can draw, for both desktops' checks (smoke-panel, smoke-placed-gnome): a mouse
 * that began its drag on another screen sends one for every movement, up to a
 * thousand a second, and a large picture takes several milliseconds to draw.
 * Drawn one after the other, the deck was seconds behind the hand.
 *
 * Counted against the same machine's own pace, one arrangement at a time, so
 * that neither a slow nor a fast one changes the answer.
 */
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const { arrangeFrame, spriteFrameParts } = await import(path.join(REPO, 'dist/drivers/panel-frames.js'));

const SIZE = { w: 900, h: 500 };
/** Where the picture is left. */
export const LAST = { x: 41, y: 23, ...SIZE };

/**
 * `proc` is the overlay's. Its answers are heard as they come: looked for every so
 * often, the looking would be most of what one arrangement at a time takes.
 * Resolves with the ms thirty arrangements took one at a time, and three hundred
 * waiting together: alone, and with a small picture before each, as a deck's size is
 * said while it is changed. The picture, of one colour, is left at LAST.
 */
export async function arrangedInABurst(proc, color) {
  let [drawn, rest, heard] = [0, '', () => undefined];
  const hear = (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    drawn += lines.filter((line) => line.includes('"drawn"')).length;
    heard();
  };
  proc.stdout.on('data', hear);
  const picture = (id, w, h) => Buffer.concat(spriteFrameParts(id, w, h, Buffer.alloc(w * h * 4, Buffer.from([...color, 255]))));
  const small = picture(3, 1, 1);
  const at = (i, n) => arrangeFrame([{ id: 1, ...LAST, x: LAST.x + ((n - 1 - i) % 200), y: LAST.y + ((n - 1 - i) % 90) }]);
  /** Until all that was sent before it is done: a picture is answered, an arrangement is not. */
  const took = (bytes, pictures = 0) =>
    new Promise((resolve) => {
      const from = process.hrtime.bigint();
      const n = drawn + pictures + 1;
      const never = setTimeout(() => resolve(Infinity), 20_000);
      heard = () => {
        if (drawn < n) return;
        clearTimeout(never);
        resolve(Number(process.hrtime.bigint() - from) / 1e6);
      };
      proc.stdin.write(Buffer.concat([...bytes, small]));
    });
  await took([picture(1, SIZE.w, SIZE.h)], 1);
  let one = 0;
  for (let i = 0; i < 30; i++) one += await took([at(i, 30)]);
  const many = Array.from({ length: 300 }, (_, i) => at(i, 300));
  const [together, between] = [await took(many), await took(many.flatMap((a) => [small, a]), 300)];
  proc.stdout.off('data', hear);
  return { one, together, between, says: `thirty one at a time ${one.toFixed(0)} ms, three hundred waiting ${together.toFixed(0)} ms, with another picture before each ${between.toFixed(0)} ms` };
}
