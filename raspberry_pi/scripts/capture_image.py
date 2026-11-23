#!/usr/bin/env python3
"""Optag billede til dataset fra Raspberry Pi kamera eller USB webcam."""
from pathlib import Path
import argparse
import time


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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--source", choices=["picamera2", "usb"], default="picamera2")
    parser.add_argument("--device", type=int, default=0, help="USB-kameraindeks")
    parser.add_argument(
        "--lens-position", type=float, default=None,
        help="Lås fokus (Camera Module 3). Enhed: dioptrier = 1/afstand i meter, "
             "fx 4.0 = 25 cm, 0 = uendeligt. Udelades: autofokus før hvert billede.",
    )
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.source == "picamera2":
        try:
            from picamera2 import Picamera2
        except ImportError as exc:
            raise SystemExit("Picamera2 mangler. Installer via apt på Raspberry Pi OS") from exc
        picam2 = Picamera2()
        try:
            config = picam2.create_still_configuration(main={"size": (640, 480)})
            picam2.configure(config)
            picam2.start()
            time.sleep(1.5)  # lad eksponering og hvidbalance falde på plads
            stil_fokus(picam2, args.lens_position)
            picam2.capture_file(str(args.output))
        finally:
            picam2.stop()
            picam2.close()
    else:
        try:
            import cv2
        except ImportError as exc:
            raise SystemExit("OpenCV mangler (python3-opencv eller pip opencv-python)") from exc
        cam = cv2.VideoCapture(args.device)
        try:
            if not cam.isOpened():
                raise RuntimeError("Kan ikke åbne USB-kamera")
            time.sleep(0.5)
            ok, frame = cam.read()
            if not ok or not cv2.imwrite(str(args.output), frame):
                raise RuntimeError("Kunne ikke optage/gemme billede")
        finally:
            cam.release()
    print(f"Billede gemt: {args.output}")


if __name__ == "__main__":
    main()
