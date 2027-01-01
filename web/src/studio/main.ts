// The studio is a dev tool: everything heavy is behind this import, and no other page knows of it.
void import('./app').then((m) => m.start(document.getElementById('app')!));
