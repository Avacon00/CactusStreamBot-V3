const MIN_REVERSAL = 18; // CSS pixels
const MIN_SPEED = 0.45; // CSS pixels per millisecond
const MAX_PAUSE = 130;
const TURN_WINDOW = 480;
export const CURSOR_SHAKE_TURNS = 4;

/** Detects fast, alternating strokes and rejects ordinary movement and small jitter. */
export class CursorShake {
  private direction = 0;
  private lastMove = -Infinity;
  private extremeX = 0;
  private extremeAt = 0;
  private turns: number[] = [];

  reset(): void {
    this.direction = 0;
    this.lastMove = -Infinity;
    this.turns = [];
  }

  /** Returns the streak length only when this sample completes a qualifying turn. */
  move(x: number, at: number): number {
    if (at - this.lastMove > MAX_PAUSE) {
      this.reset();
      this.extremeX = x;
      this.extremeAt = at;
    }
    this.lastMove = at;

    const distance = x - this.extremeX;
    if (this.direction === 0) {
      if (Math.abs(distance) < MIN_REVERSAL) return 0;
      this.direction = Math.sign(distance);
    } else if (distance * this.direction < 0) {
      if (Math.abs(distance) < MIN_REVERSAL) return 0;
      this.direction = -this.direction;
      const speed = Math.abs(distance) / Math.max(1, at - this.extremeAt);
      this.extremeX = x;
      this.extremeAt = at;
      if (speed < MIN_SPEED) {
        this.turns = [];
        return 0;
      }
      this.turns = this.turns.filter((turn) => at - turn <= TURN_WINDOW);
      return this.turns.push(at);
    }

    if (distance !== 0) {
      this.extremeX = x;
      this.extremeAt = at;
    }
    return 0;
  }
}
