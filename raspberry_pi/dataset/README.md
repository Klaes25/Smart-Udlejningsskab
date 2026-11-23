# Træningsdata (skal I selv indsamle)

Eksempel på struktur:

```text
dataset/
  train/
    arduino/       (billeder)
    raspberry_pi/  (billeder)
    tom/           (billeder uden udstyr)
  val/
    arduino/
    raspberry_pi/
    tom/
  test/
    arduino/
    raspberry_pi/
    tom/
```

Mapperne `train`, `val` og `test` skal have **samme klassenavne**.
Trænings-, validerings- og testbilleder skal være forskellige.
Brug gerne optagelser fra forskellige sessioner, ikke næsten identiske videoframes.
Tag fotos i det **faktiske skab** med fast kamera og varieret belysning.
Gem ikke billeder af personers ansigter, kort eller andre personoplysninger.
