export function createSteps(enabled) {
  let stage = 'dispatch';
  let ended = false;
  const line = (text) => { if (enabled) console.error(text); };
  const token = (value) => String(value ?? 'null').replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ');
  return {
    start() { line('STEPS dispatch,backend,record'); line('STEP dispatch start'); },
    dispatched(model, effort) {
      line(`STEP dispatch done ${token(model)} ${token(effort)}`);
      stage = 'backend';
    },
    backendStart() { line('STEP backend start'); },
    backendDone({ code, timedOut, cancelled, success }) {
      line(timedOut ? 'STEP backend fail timeout' : cancelled ? 'STEP backend fail cancelled' :
        success ? 'STEP backend done' : `STEP backend fail exit ${code === 0 || code == null ? 1 : code}`);
      stage = 'record';
    },
    recorded(ok) { line(ok ? 'STEP record done' : 'STEP record fail session changed'); ended = true; },
    fail(error) {
      if (ended) return;
      const reason = String(error.code ?? error.message ?? 'error').replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 120);
      line(stage === 'backend' ? (error.code === 'INTERRUPTED' ? 'STEP backend fail cancelled' : 'STEP backend fail exit 1') : `STEP ${stage} fail ${reason}`);
      ended = true;
    },
  };
}
