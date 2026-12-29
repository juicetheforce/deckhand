import { activeIcon } from '../state-icons.js';
import { input } from '../input.js';
import type { ActionContext, ActionDef, ActionHandler, DisplayPatch } from '../types.js';
import { HOTKEY_GAP_MS, TEXT_DELAY_MS } from '../input-timing.js';

const saidStopped = new WeakSet<ActionContext>();
/** The session locked while the action ran, so the rest of its keys are not pressed (input.ts mayPress). No failure: said in the journal, once an action. */
function stoppedByLock(ctx: ActionContext): void {
  if (!saidStopped.has(ctx)) ctx.log('the session locked: this action presses no more keys');
  saidStopped.add(ctx);
}

/**
 * hotkey — send a key combo to whatever currently has focus.
 *
 *   { "type": "hotkey", "keys": "ctrl+alt+3" }
 *   { "type": "hotkey", "keys": ["ctrl+c", "ctrl+v"] }   sequence
 *   { "type": "hotkey", "keys": "v", "holdMs": 400 }     press and hold
 *   { "type": "hotkey", "keys": "f13", "repeat": 3 }
 */
export const hotkey: ActionHandler = {
  async execute(ctx, params: ActionDef) {
    const raw = params.keys;
    const combos = Array.isArray(raw) ? (raw as string[]) : [String(raw ?? '')];
    if (combos.length === 0 || combos[0] === '') {
      throw new Error('hotkey action needs a "keys" value');
    }

    const holdMs = typeof params.holdMs === 'number' ? params.holdMs : 0;
    const repeat = typeof params.repeat === 'number' ? Math.max(1, params.repeat) : 1;
    const gapMs = typeof params.gapMs === 'number' ? params.gapMs : HOTKEY_GAP_MS;

    for (let i = 0; i < repeat; i++) {
      for (const combo of combos) {
        if (!(holdMs > 0 ? await input.hold(combo, holdMs, ctx) : await input.tap(combo, ctx))) return stoppedByLock(ctx);
        if (combos.length > 1) await new Promise((r) => setTimeout(r, gapMs));
      }
      if (repeat > 1 && i < repeat - 1) await new Promise((r) => setTimeout(r, gapMs));
    }
  },
};

/**
 * text — type a literal string (US layout).
 *
 *   { "type": "text", "text": "gg wp\n" }
 */
export const text: ActionHandler = {
  async execute(ctx, params: ActionDef) {
    const value = params.text;
    if (typeof value !== 'string') throw new Error('text action needs a "text" string');
    const delayMs = typeof params.delayMs === 'number' ? params.delayMs : TEXT_DELAY_MS;
    if (!(await input.type(value, ctx, delayMs))) stoppedByLock(ctx);
  },
};

/**
 * keyHold — hold a combo down until the button is released. Pair it with
 * onRelease for push-to-talk style bindings.
 *
 *   { "type": "keyHold", "keys": "f14", "state": "down" }
 */
export const keyHold: ActionHandler = {
  async execute(ctx, params: ActionDef) {
    const combo = String(params.keys ?? '');
    if (!combo) throw new Error('keyHold action needs a "keys" value');
    if (params.state !== 'up') {
      if (!(await input.down(combo, ctx))) stoppedByLock(ctx);
    } else if (!input.lockedSince(ctx)) await input.up(combo, ctx.source);
  },
};

/**
 * toggle — a latching key. Press once and the combo
 * goes down and stays down; press again and it releases. Unlike `keyHold`,
 * which is momentary and follows the finger, the daemon holds the state and
 * ignores the physical release.
 *
 *   { "icon": "~/icons/off.png",
 *     "action": { "type": "toggle", "keys": "shift", "iconActive": "~/icons/on.png" } }
 *
 * The state belongs to the deck session, not here: it owns the lifecycle, and
 * every way off a page — a page or profile change, the deck going, the session
 * locking, the helper restarting — has to release the key. Nothing may leave a combo held with no
 * key able to release it.
 */
export const toggle: ActionHandler = {
  async execute(ctx, params: ActionDef) {
    const combo = String(params.keys ?? '');
    if (!combo) throw new Error('toggle action needs a "keys" value');
    // A latch is a deck key's state: it is released by pressing that key
    // again. Over the socket there is no key to press, and the socket's own
    // rule is that an action it runs never leaves a key held.
    if (ctx.source !== 'deck' || ctx.key === null) {
      throw new Error('a toggle latches a deck key, so it cannot be run from the control socket');
    }
    if (!(await ctx.deck.toggleLatch(ctx.key, combo, ctx))) stoppedByLock(ctx);
  },

  // Reads the session's own state; no I/O, so it costs nothing per render.
  iconState: (_params: ActionDef, ctx) => ({ latched: ctx ? ctx.deck.isLatched(ctx.key) : false }),
  active: (_params: ActionDef, ctx) => (ctx ? ctx.deck.isLatched(ctx.key) : false),

  async describe(ctx, params: ActionDef): Promise<DisplayPatch | null> {
    const latched = ctx.deck.isLatched(ctx.key);
    const patch: DisplayPatch = {};
    // The same shape as audio.micMute: an icon or label for each state is used
    // when it is set, and the background says which state it is in either way.
    if (latched) {
      // Held down is its active state (src/state-icons.ts); up is the key's own icon.
      const icon = activeIcon(params, true);
      if (icon) patch.icon = icon;
      if (params.labelOn) patch.label = String(params.labelOn);
      patch.background = String(params.onBackground ?? '#1d3a5a');
    } else {
      if (params.labelOff) patch.label = String(params.labelOff);
      patch.background = String(params.offBackground ?? '#101014');
    }
    return patch;
  },
};
