/**
 * An extension has no tab of its own here: its pop-up and whatever it opens borrow the
 * user's pane. When it then closes "its" tab, the pane goes back to the page the user was on.
 */
type Tab = {
  isDestroyed?(): boolean;
  navigationHistory: { getActiveIndex(): number; goToIndex(index: number): void };
};

export function createReturnPoints<T extends Tab & object>() {
  const points = new WeakMap<T, number>();
  return {
    /** Call before loading an extension's page: remembers where the user is, once. */
    borrow(tab: T): void {
      if (!tab.isDestroyed?.() && !points.has(tab)) points.set(tab, tab.navigationHistory.getActiveIndex());
    },
    /** A close of the tab: true when it was borrowed and has gone back. */
    giveBack(tab: T): boolean {
      const index = points.get(tab);
      if (index === undefined) return false;
      points.delete(tab);
      // The extension host also reports a tab the user closed: its page is gone by then.
      if (tab.isDestroyed?.()) return false;
      tab.navigationHistory.goToIndex(index);
      return true;
    },
  };
}
