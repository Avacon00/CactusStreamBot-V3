// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { alignDashboardRows, clearDashboardRowAlignment } from "./dashboard-row-align";

// jsdom has no layout engine: rectangles represent measured browser geometry,
// including an existing minimum height from the previous observer pass.
function fixture() {
  const grid = document.createElement("div");
  document.body.append(grid);
  function card(id: string, wide: boolean, x: number, top: number, width: number, naturalHeight: number, y: number) {
    const section = document.createElement("section");
    section.dataset.dashboardWidget = id;
    section.dataset.gridY = String(y);
    section.dataset.gridH = wide ? "6" : "3";
    if (wide) section.className = "dashboard-widget-wide";
    const body = document.createElement("div");
    body.className = "dashboard-widget-card";
    section.append(body);
    grid.append(section);
    const position = { x, top, width, naturalHeight };
    body.getBoundingClientRect = () => {
      const height = Math.max(position.naturalHeight, Number.parseFloat(body.style.minHeight) || 0);
      return { x: position.x, left: position.x, right: position.x + position.width, y: position.top, top: position.top, bottom: position.top + height, width: position.width, height, toJSON: () => ({}) };
    };
    return { section, body, position };
  }
  return { grid, card };
}
afterEach(() => { document.body.replaceChildren(); });

describe("dashboard row alignment", () => {
  it("does not extend portrait chat to widgets physically below it", () => {
    const { grid, card } = fixture();
    const chat = card("chat", true, 0, 0, 784, 600, 0);
    const activity = card("activity", false, 0, 616, 384, 300, 0);
    const hype = card("hype", false, 400, 616, 384, 200, 3);
    for (let pass = 0; pass < 5; pass += 1) {
      activity.position.top = chat.body.getBoundingClientRect().bottom + 16;
      hype.position.top = activity.position.top;
      alignDashboardRows(grid);
    }
    expect(chat.body.style.minHeight).toBe("");
    expect(activity.body.style.minHeight).toBe("");
    expect(hype.body.style.minHeight).toBe("");
    expect(chat.body.getBoundingClientRect().height).toBe(600);
  });

  it("aligns the bottom card of an adjacent desktop column", () => {
    const { grid, card } = fixture();
    const chat = card("chat", true, 0, 0, 600, 600, 0);
    const activity = card("activity", false, 620, 0, 280, 300, 0);
    const hype = card("hype", false, 620, 320, 280, 200, 3);
    alignDashboardRows(grid);
    expect(activity.body.style.minHeight).toBe("");
    expect(hype.body.getBoundingClientRect().bottom).toBe(601);
    expect(chat.body.getBoundingClientRect().height).toBe(600);
    const first = hype.body.style.minHeight;
    for (let pass = 0; pass < 5; pass += 1) alignDashboardRows(grid);
    expect(hype.body.style.minHeight).toBe(first);
    expect(hype.body.getBoundingClientRect().bottom).toBe(601);
  });

  it("clears desktop minimum heights when the column moves below chat", () => {
    const { grid, card } = fixture();
    const chat = card("chat", true, 0, 0, 600, 600, 0);
    const activity = card("activity", false, 620, 0, 280, 300, 0);
    const hype = card("hype", false, 620, 320, 280, 200, 3);
    alignDashboardRows(grid);
    expect(hype.body.getBoundingClientRect().height).toBe(281);
    activity.position.x = 0; activity.position.top = 616;
    hype.position.x = 300; hype.position.top = 616;
    alignDashboardRows(grid);
    expect(hype.body.style.minHeight).toBe("");
    expect(chat.body.getBoundingClientRect().height).toBe(600);
    expect(hype.body.getBoundingClientRect().height).toBe(200);
  });

  it("ignores collapsed cards and unrelated later rows", () => {
    const { grid, card } = fixture();
    const chat = card("chat", true, 0, 0, 600, 600, 0);
    const collapsed = card("activity", false, 620, 0, 280, 900, 0);
    collapsed.section.dataset.collapsed = "true";
    const later = card("later", false, 620, 620, 280, 400, 6);
    alignDashboardRows(grid);
    expect(chat.body.style.minHeight).toBe("");
    expect(collapsed.body.style.minHeight).toBe("");
    expect(later.body.style.minHeight).toBe("");
  });
});

it("clears measured minimum heights before returning to native grid rows", () => {
  const { grid, card } = fixture();
  card("chat", true, 0, 0, 600, 600, 0);
  const hype = card("hype", false, 620, 320, 280, 200, 3);
  alignDashboardRows(grid);
  expect(hype.body.getBoundingClientRect().height).toBe(281);
  clearDashboardRowAlignment(grid);
  expect(hype.body.getBoundingClientRect().height).toBe(200);
  expect(hype.body.dataset.rowAlign).toBeUndefined();
});
