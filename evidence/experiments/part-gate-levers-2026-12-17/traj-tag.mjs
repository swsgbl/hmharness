// Tags the analyzer's rows (stdin, one JSON a line) with the lever they were read under, and shortens
// the run's name; stdout, one JSON a line.
//   node traj-tag.mjs <lever>
let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  for (const line of text.split('\n').filter(Boolean)) {
    const row = JSON.parse(line);
    row.lever = process.argv[2];
    row.run = String(row.run).replace(/--mxq[a-z0-9]+--/, ' #');
    console.log(JSON.stringify(row));
  }
});
