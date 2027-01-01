const path = require('path');
const { runTests } = require('@vscode/test-electron');

// Real-API integration tests. The extension under development is an empty
// fixture on purpose: mql-clangd itself must not activate in the test host,
// because activation opens panels and would interfere with editor focus.
async function main() {
    try {
        await runTests({
            extensionDevelopmentPath: path.resolve(__dirname, 'integration/fixture'),
            extensionTestsPath: path.resolve(__dirname, 'integration/redirect'),
            version: 'stable'
        });
    } catch (err) {
        console.error('Failed to run integration tests', err);
        process.exit(1);
    }
}

main();
