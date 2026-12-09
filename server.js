const path = require('path');
const express = require('express');

const app = express();
const port = Number(process.env.PORT) || 3000;
const rootDir = __dirname;

app.disable('x-powered-by');
app.use(express.static(rootDir, {
  index: 'index.html',
  extensions: ['html'],
}));

app.get('*', (_req, res) => {
  res.sendFile(path.join(rootDir, 'index.html'));
});

app.listen(port, '0.0.0.0', () => {
  console.log(`ORBITAL SALVAGE server listening on http://0.0.0.0:${port}`);
});
