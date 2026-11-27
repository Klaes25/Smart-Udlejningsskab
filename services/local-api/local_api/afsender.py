"""HTTP-afsender: sender en portion fra udbakken til central API.

Formatet er et forslag, der skal bekræftes med den webansvarlige:

  POST <CENTRAL_API_URL>
  Authorization: Bearer <CENTRAL_API_TOKEN>
  {"skab": "skab1", "haendelser": [<udbakke.som_besked>, ...]}

  200 {"modtaget": ["<uuid>", ...],
       "afvist": [{"haendelse_uuid": "<uuid>", "aarsag": "..."}]}

Kun et gyldigt 200-svar ændrer udbakken. Alt andet (netværksfejl, timeout,
omdirigering, 4xx, 5xx eller et svar i forkert format) kaster en undtagelse,
så hændelserne bliver liggende og prøves igen senere. En hændelse markeres
kun som afvist, når modtageren har nævnt netop den hændelse. Tokenet sendes
aldrig til en anden adresse end den konfigurerede og skrives ikke i logs.
"""
from typing import Any

import httpx

from local_api.udbakke import MAKS_FEJLTEKST, Kvittering

MAKS_SVAR_BYTES = 256 * 1024


class AfsendelsesFejl(Exception):
    """Midlertidig fejl. Udbakken prøver igen senere."""


class HttpAfsender:
    def __init__(self, url: str, token: str, skab: str, ca_cert: str | None = None,
                 timeout: float = 10.0, transport: httpx.BaseTransport | None = None):
        self.url = url
        self.skab = skab
        self._klient = httpx.Client(
            headers={"Authorization": f"Bearer {token}", "User-Agent": "udlaansskab-local-api"},
            timeout=timeout,
            follow_redirects=False,  # tokenet må ikke følge med til en anden adresse
            verify=ca_cert or True,
            transport=transport,
        )

    def __call__(self, beskeder: list[dict]) -> Kvittering:
        try:
            svar = self._klient.post(self.url, json={"skab": self.skab, "haendelser": beskeder})
        except httpx.HTTPError as fejl:
            # Undtagelsens tekst kan indeholde URL'en, men aldrig headere.
            raise AfsendelsesFejl(f"Ingen forbindelse: {type(fejl).__name__}") from None
        if svar.status_code != 200:
            raise AfsendelsesFejl(f"HTTP {svar.status_code}")
        if len(svar.content) > MAKS_SVAR_BYTES:
            raise AfsendelsesFejl("Svaret er for stort")
        try:
            krop = svar.json()
        except ValueError:
            raise AfsendelsesFejl("Svaret er ikke JSON") from None
        return fortolk_kvittering(krop, {b["haendelse_uuid"] for b in beskeder})

    def luk(self) -> None:
        self._klient.close()


def fortolk_kvittering(krop: Any, sendte: set[str]) -> Kvittering:
    """Validér modtagerens svar. Ukendte uuid'er ignoreres, forkert format afvises."""
    if not isinstance(krop, dict):
        raise AfsendelsesFejl("Kvitteringen er ikke et objekt")
    modtaget = krop.get("modtaget", [])
    afvist = krop.get("afvist", [])
    if not isinstance(modtaget, list) or not all(isinstance(u, str) for u in modtaget):
        raise AfsendelsesFejl("'modtaget' skal være en liste af uuid'er")
    if not isinstance(afvist, list):
        raise AfsendelsesFejl("'afvist' skal være en liste")
    kv = Kvittering(modtaget={u for u in modtaget if u in sendte})
    for a in afvist:
        if not (isinstance(a, dict) and isinstance(a.get("haendelse_uuid"), str)
                and isinstance(a.get("aarsag", ""), str)):
            raise AfsendelsesFejl("Afvisning i forkert format")
        u = a["haendelse_uuid"]
        if u in sendte and u not in kv.modtaget:  # modtaget vinder over afvist
            kv.afvist[u] = (a.get("aarsag") or "Afvist uden årsag")[:MAKS_FEJLTEKST]
    return kv
