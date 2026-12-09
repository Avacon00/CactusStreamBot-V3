/**
 * Ersetzt einen Ausgabeordner erst, wenn der neue vollständig ist: gefüllt wird in einem Nachbarordner, dann wird
 * getauscht. Scheitert das Füllen oder der Tausch, bleibt der bisherige Satz lesbar.
 */

import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";

export function replaceDirectory(target, fill) {
  const staging = `${target}.neu`;
  const previous = `${target}.alt`;
  const remove = (dir) => rmSync(dir, { recursive: true, force: true });
  // Ein mitten im Tausch beendeter Lauf hinterlässt den letzten vollständigen Satz unter `.alt`.
  if (!existsSync(target) && existsSync(previous)) renameSync(previous, target);
  remove(staging);
  mkdirSync(staging, { recursive: true });
  try {
    fill(staging);
  } catch (error) {
    remove(staging);
    throw error;
  }
  remove(previous);
  const hadPrevious = existsSync(target);
  if (hadPrevious) renameSync(target, previous);
  try {
    renameSync(staging, target);
  } catch (error) {
    if (hadPrevious) renameSync(previous, target);
    throw error;
  }
  remove(previous);
}
