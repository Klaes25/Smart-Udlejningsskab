"""Samlet afleveringsvurdering og lokal lagring (F11/F12)."""
from pathlib import Path
from udlaan_ml.database import Haendelse, gem_aflevering
from udlaan_ml.decision import vurder_aflevering


def registrer_aflevering(
    db_sti: Path, *, forventet_type: str, genkendt_type: str,
    sikkerhed: float, laage_lukket: bool, graense: float = 0.85,
) -> Haendelse:
    """Returnér kun en gennemført aflevering, når den ER gemt lokalt."""
    vurdering = vurder_aflevering(
        forventet_type, genkendt_type, sikkerhed, laage_lukket, graense
    )
    return gem_aflevering(
        db_sti, forventet_type=forventet_type, genkendt_type=genkendt_type,
        sikkerhed=sikkerhed, laage_lukket=laage_lukket,
        status=vurdering.status, forklaring=vurdering.forklaring,
    )
