"""Fælles kamerafunktioner til Raspberry Pi Camera Module (Picamera2)."""
from pathlib import Path
import time

# Samme opløsning til træningsbilleder og drift – ellers passer modellen ikke.
# 16:9 som sensoren, så billedet ikke beskæres i siderne.
BILLEDSTOERRELSE = (640, 360)
# Camera Module 3 (imx708): 2304x1296 er hele sensoren binnet 2x2. Uden dette
# vælger Picamera2 1536x864, som kun er et udsnit fra midten (ca. halvt synsfelt).
SENSORSTOERRELSE = (2304, 1296)


def stillkonfiguration(picam2):
    """Stillbillede i BILLEDSTOERRELSE med hele kameraets synsfelt."""
    return picam2.create_still_configuration(main={"size": BILLEDSTOERRELSE},
                                             sensor={"output_size": SENSORSTOERRELSE})


def stil_fokus(picam2, lens_position):
    """Camera Module 3 har autofokus, men Picamera2 fokuserer ikke af sig selv.

    Kameraer uden autofokus (fx Camera Module 2) springes over.
    """
    if "AfMode" not in picam2.camera_controls:
        return
    from libcamera import controls
    if lens_position is not None:
        # Fast fokus: ens skarphed på alle billeder – bedst til træningsdata.
        picam2.set_controls({"AfMode": controls.AfModeEnum.Manual,
                             "LensPosition": lens_position})
        time.sleep(0.5)  # giv linsen tid til at flytte sig
    elif not picam2.autofocus_cycle():
        print("Advarsel: autofokus lykkedes ikke – billedet kan være sløret")


class Kamera:
    """Holder kameraet åbent, så hvert billede ikke koster 2 sekunders opstart."""

    def __init__(self, lens_position=None):
        try:
            from picamera2 import Picamera2
        except ImportError as exc:
            raise RuntimeError("Picamera2 mangler (sudo apt install python3-picamera2)") from exc
        self.lens_position = lens_position
        self.picam2 = Picamera2()
        self.picam2.configure(stillkonfiguration(self.picam2))
        self.picam2.start()
        time.sleep(1.5)  # lad eksponering og hvidbalance falde på plads
        if lens_position is not None:
            stil_fokus(self.picam2, lens_position)  # låst fokus sættes én gang

    def tag_billede(self, sti: Path) -> Path:
        sti = Path(sti)
        sti.parent.mkdir(parents=True, exist_ok=True)
        if self.lens_position is None:
            stil_fokus(self.picam2, None)  # autofokus før hvert billede
        self.picam2.capture_file(str(sti))
        return sti

    def tag_traeningsbillede(self, sti: Path) -> None:
        # Brug det eksisterende fokus og den eksisterende stream. Ingen
        # fokuseringscyklus må blokere en samtidig afleveringsanmodning.
        self.picam2.capture_file(str(sti))

    def luk(self):
        self.picam2.stop()
        self.picam2.close()
