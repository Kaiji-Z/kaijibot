// npm 11's stderr (`--loglevel error`) from a global install that could not rename the package
// folder, copied from the failing `kaijibot update` reproduced on 2026-12-09 (Windows 11, with
// one process whose working directory was the install folder).
export const NPM_INSTALL_DIR_IN_USE_OUTPUT = [
  "npm error code EBUSY",
  "npm error syscall rename",
  "npm error path C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot",
  "npm error dest C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\.kaijibot-aJIrarD9",
  "npm error errno -4082",
  "npm error EBUSY: resource busy or locked, rename 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot' -> 'C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\.kaijibot-aJIrarD9'",
  "npm error A complete log of this run can be found in: C:\\Users\\kaiji\\AppData\\Local\\npm-cache\\_logs\\2026-12-09T12_33_14_989Z-debug-0.log",
].join("\n");

export const NPM_INSTALL_DIR_IN_USE_ROOT =
  "C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot";
