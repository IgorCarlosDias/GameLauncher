const sqlite3 = require('./backend/node_modules/sqlite3').verbose();
const db = new sqlite3.Database('./backend/database.sqlite');
db.all("SELECT id, name, custom_name, path, resolved_exe, extension FROM games WHERE name LIKE '%Heat%' OR name LIKE '%NFS%' OR name LIKE '%Need%' OR custom_name LIKE '%Heat%' OR custom_name LIKE '%NFS%' OR custom_name LIKE '%Need%'", (err, rows) => {
  if (err) console.error(err);
  else console.log(JSON.stringify(rows, null, 2));
  db.close();
});
