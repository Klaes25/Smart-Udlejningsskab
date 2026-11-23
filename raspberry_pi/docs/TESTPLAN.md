# Testplan – billedgenkendelse og afleveringskontrol

F11: En aflevering må først være gennemført, når låge er lukket, genstandstypen
matcher forventet type, og hændelsen er gemt lokalt.

F12: Forkert eller usikker genstandstype skal have status `AFVENTER_KONTROL`.

| Test-ID | Input | Forventet status | Automatiseret? |
|---|---|---|---|
| T01 | Korrekt klasse, score ≥ 0,85, låge lukket | GODKENDT, gemt i SQLite | Ja |
| T02 | Forkert klasse, låge lukket | AFVENTER_KONTROL | Ja |
| T03 | Korrekt klasse, score 0,6 | AFVENTER_KONTROL | Ja |
| T04 | Korrekt klasse, låge åben | AFVENTER_LAAGE | Ja |
| T05 | SQLite-lagring fejler | Ingen godkendt tilbagemelding | Ja |
| T06 | Ny test-session med rigtige fotos | Dokumentér confusion matrix | Efter data |
| T07 | Ukendt genstand, som ligner kendt klasse | Undersøg falske godkendelser | Efter data |

**Vigtigt:** T01–T05 beviser kun, at programlogikken fungerer med simulerede
ML-scores. De tester ikke modellens nøjagtighed eller lågesensoren fysisk.

Ved ML-test skal I rapportere nøjagtighed, per-klasse fejl og især **falske
godkendelser**. Vælg først endelig grænse efter målinger; 0,85 er et eksempel.
