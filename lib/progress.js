// Job progress global — dilaporkan ke frontend via GET /api/progress
let job = null;

function start(label, total = 0) {
  job = {
    label: String(label || 'Bekerja'),
    done: 0,
    total: Number(total) || 0,
    count: 0,
    current: '',
    startedAt: Date.now(),
    ts: Date.now(),
    finished: false
  };
}

function update(patch = {}) {
  if (job && !job.finished) {
    Object.assign(job, patch);
    job.ts = Date.now();
  }
}

function tick(done, total, label, current) {
  update({
    done,
    total: Number(total) || (job ? job.total : 0),
    ...(label ? { label: String(label) } : {}),
    ...(current ? { current: String(current) } : {})
  });
}

function note(current) {
  update({ current: String(current || '') });
}

function finish() {
  if (job) {
    job.finished = true;
    job.ts = Date.now();
  }
}

function get() {
  if (!job || job.finished) return null;
  if (Date.now() - job.ts > 10 * 60 * 1000) return null;
  const { finished, ts, ...rest } = job;
  return rest;
}

module.exports = { start, update, tick, note, finish, get };
