/**
 * 极简串行队列：保证异步任务按调用顺序执行。
 * 用于 background 里「service worker 冷启动 reconcile」与「用户操作提交」之间的排序，
 * 避免旧的代理配置在新配置之后才被写入（会导致 UI 显示已绑定、浏览器却仍走旧路由）。
 *
 * @returns {(task: () => Promise<any>) => Promise<any>}
 */
export function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
