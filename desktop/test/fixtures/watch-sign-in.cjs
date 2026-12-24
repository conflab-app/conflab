// Loaded into the real app before its own code (electron -r), for smoke.e2e.mjs. No call reaches
// the real safeStorage or the browser: each is written down in globalThis.touched and fails. And a
// project's process gets the Conflab in the folder CONFLAB_TEST_SRC instead of the real one.
const { safeStorage, shell, utilityProcess } = require('electron');

globalThis.touched = [];
const refuse = (object, name) => {
  object[name] = async () => { globalThis.touched.push(name); throw new Error('not in a test'); };
};
for (const name of ['isAsyncEncryptionAvailable', 'encryptStringAsync', 'decryptStringAsync',
  'isEncryptionAvailable', 'encryptString', 'decryptString']) refuse(safeStorage, name);
refuse(shell, 'openExternal');

const { fork } = utilityProcess;
utilityProcess.fork = (file, args, options) => (
  fork(file, options.serviceName === 'Conflab host' ? [args[0], process.env.CONFLAB_TEST_SRC, ...args.slice(2)] : args, options)
);
