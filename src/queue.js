// Serial queue: at most one task runs at a time, order preserved. A failing task
// rejects its own caller but never breaks the chain for later tasks.
export function createQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const result = tail.then(task, task);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
