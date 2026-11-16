/**
 * Reporter de Jest que deja constancia de CADA test que falla, con el
 * mensaje completo, cuánto tardó y la carga del momento, en
 * `apps/api/.jest-failures/failures.jsonl` (ignorado por git).
 *
 * Por qué: algunas fallas intermitentes (p. ej. plan-lifecycle en
 * noviembre 2026) aparecieron una sola vez y el resumen de la corrida no
 * guardó el mensaje. Con esto, la próxima vez queda la evidencia para
 * identificar la causa en lugar de adivinarla.
 *
 * No escribe nada si todo pasa. No registra variables de entorno ni datos
 * de la base: solo nombres de test, mensajes de error y tiempos.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

class FailureReporter {
  constructor(globalConfig) {
    this.dir = path.join(globalConfig.rootDir, '..', '.jest-failures');
    this.started = new Date().toISOString();
    this.workers = globalConfig.maxWorkers;
  }

  onTestResult(test, result) {
    const failed = result.testResults.filter((t) => t.status === 'failed');
    if (!failed.length && !result.testExecError) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const load = os.loadavg();
    const lines = (result.testExecError ? [{ title: '(la suite no corrió)', failureMessages: [String(result.testExecError.message)] }] : failed).map((t) =>
      JSON.stringify({
        at: new Date().toISOString(),
        runStarted: this.started,
        file: path.relative(path.join(test.context.config.rootDir, '..'), result.testFilePath),
        test: t.ancestorTitles ? [...t.ancestorTitles, t.title].join(' › ') : t.title,
        durationMs: t.duration ?? null,
        suiteDurationMs: result.perfStats ? result.perfStats.end - result.perfStats.start : null,
        workers: this.workers,
        freeMemMb: Math.round(os.freemem() / 1048576),
        loadAvg: load.every((x) => x === 0) ? null : load,
        // El mensaje completo, sin el stack de node_modules.
        messages: (t.failureMessages || []).map((m) =>
          String(m)
            .split('\n')
            .filter((l) => !/node_modules/.test(l))
            .join('\n')
            .slice(0, 8000),
        ),
      }),
    );
    fs.appendFileSync(path.join(this.dir, 'failures.jsonl'), lines.join('\n') + '\n');
  }
}

module.exports = FailureReporter;
