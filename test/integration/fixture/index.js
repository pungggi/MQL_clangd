// Empty host extension: the integration tests require the modules under test
// directly and only need a plain VS Code extension host around them.
function activate() {}
function deactivate() {}
module.exports = { activate, deactivate };
