"""Læs /health fra stdin. Uden argument: vis status. Med 'sendt': skriv kun antal sendte."""
import json
import sys

d = json.load(sys.stdin)
u = d["udbakke"]
if sys.argv[1:] == ["sendt"]:
    print(u["sendt"])
else:
    print(f"status={d['status']} ventende={u['ventende']} sendt={u['sendt']} afvist={u['afvist']} med_fejl={u['med_fejl']}")
