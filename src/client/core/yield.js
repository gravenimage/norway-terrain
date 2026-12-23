/** Cooperative scheduling for building and amenity batches. */
export function yieldToBrowser() {
  if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') {
    return scheduler.yield();
  }
  return new Promise(resolve => setTimeout(resolve, 0));
}

export function makeBudget(budgetMs = 8) {
  let start = performance.now();
  return {
    exceeded() { return performance.now() - start >= budgetMs; },
    reset() { start = performance.now(); },
  };
}
