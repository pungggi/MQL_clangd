'use strict';
const path = require('path');
const Mocha = require('mocha');

// Entry point for @vscode/test-electron (see test/runIntegration.js). Unlike
// test/suite/index.js it does NOT install the vscode mock: these tests exercise
// the real VS Code API, which is the point (event timing, editor behaviour).
async function run() {
    const mocha = new Mocha({ ui: 'tdd', color: true });
    mocha.addFile(path.resolve(__dirname, 'redirect.test.js'));
    return new Promise((c, e) => {
        mocha.run(failures => (failures > 0 ? e(new Error(failures + ' tests failed.')) : c()));
    });
}
module.exports = { run };
