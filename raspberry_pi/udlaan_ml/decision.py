"""Regler for F11 og F12. Kan testes uden Raspberry Pi og TensorFlow."""
from dataclasses import dataclass
import math

GODKENDT = "GODKENDT"
AFVENTER_KONTROL = "AFVENTER_KONTROL"
AFVENTER_LAAGE = "AFVENTER_LAAGE"
TOM_KLASSE = "tom"  # klassen for et tomt skab – kan aldrig være en gyldig aflevering


@dataclass(frozen=True)
class Vurdering:
    status: str
    forklaring: str


def vurder_aflevering(
    forventet_type: str,
    genkendt_type: str,
    sikkerhed: float,
    laage_lukket: bool,
    graense: float = 0.85,
) -> Vurdering:
    """Vurder ML-resultat. VIGTIGT: GODKENDT gemmes først i database af workflow.

    'sikkerhed' er modellens score (ikke en bevist sandsynlighed).
    Selv høj score kan være forkert; grænsen skal vælges efter tests.
    """
    if not isinstance(laage_lukket, bool):
        raise ValueError("laage_lukket skal være bool")
    if not (0.0 <= graense <= 1.0):
        raise ValueError("graense skal være mellem 0 og 1")
    if not math.isfinite(sikkerhed) or not (0.0 <= sikkerhed <= 1.0):
        raise ValueError("sikkerhed skal være et endeligt tal mellem 0 og 1")
    if not forventet_type.strip():
        raise ValueError("forventet_type mangler")
    if forventet_type == TOM_KLASSE:
        # Ellers ville et tomt skab blive GODKENDT som "aflevering af ingenting".
        raise ValueError(f"'{TOM_KLASSE}' kan ikke være en forventet genstandstype")
    if not laage_lukket:
        return Vurdering(AFVENTER_LAAGE, "Lågen er ikke lukket")
    if not genkendt_type.strip() or sikkerhed < graense:
        return Vurdering(AFVENTER_KONTROL, "Usikkert genkendelsesresultat")
    if genkendt_type != forventet_type:
        return Vurdering(AFVENTER_KONTROL, "Forkert genstandstype")
    return Vurdering(GODKENDT, "Forventet genstandstype registreret")
