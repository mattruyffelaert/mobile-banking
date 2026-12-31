/** Process-wide state read by readiness (OBS-13) and the crash gate (OBS-37). */
export const lifecycle = {
  shuttingDown: false,
  crashed: false,
};
