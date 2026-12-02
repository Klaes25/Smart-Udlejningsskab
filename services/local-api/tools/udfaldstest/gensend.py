"""Send en allerede leveret hændelse igen med Pi-tjenestens egen afsender og vis kvitteringen."""
import os
import sqlite3
import sys

sys.path.insert(0, sys.argv[1])
from local_api.afsender import HttpAfsender  # noqa: E402
from local_api.udbakke import som_besked  # noqa: E402

conn = sqlite3.connect(os.environ["DB"])
conn.row_factory = sqlite3.Row
raekke = conn.execute("SELECT * FROM haendelser WHERE videresendt = 1 ORDER BY id LIMIT 1").fetchone()
besked = som_besked(raekke)
afsender = HttpAfsender(os.environ["URL"], os.environ["CENTRAL_API_TOKEN"], "skab1")
kvittering = afsender([besked])
afsender.luk()
uuid = besked["haendelse_uuid"]
print(f"Gensendt {uuid[:8]}…: modtaget={uuid in kvittering.modtaget}, afvist={kvittering.afvist or 'ingen'}")
