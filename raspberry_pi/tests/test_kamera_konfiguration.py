from udlaan_ml.kamera import BILLEDSTOERRELSE, SENSORSTOERRELSE, stillkonfiguration


class FakePicamera2:
    def __init__(self):
        self.kald = []

    def create_still_configuration(self, **kwargs):
        self.kald.append(kwargs)
        return kwargs


def test_stillbillede_bruger_hele_sensoren_i_samme_format():
    kamera = FakePicamera2()
    config = stillkonfiguration(kamera)
    assert config == {"main": {"size": (640, 360)}, "sensor": {"output_size": (2304, 1296)}}
    # Samme billedformat som sensoren, ellers beskæres siderne.
    assert BILLEDSTOERRELSE[0] * SENSORSTOERRELSE[1] == BILLEDSTOERRELSE[1] * SENSORSTOERRELSE[0]
