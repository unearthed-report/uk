---
listing: amazon-uk/B01I3MQ1PY
purchased: 2026-12-01
price_gbp: 15.99
markings:
  - CE
submitted: 2026-12-07
submitted_by: "@rossbuggins"
verification: reviewed
photos:
  - file: 01-plug-plug-without-earth-connection.jpg
    caption: "The plug top opened: brown and blue cores only. Nothing is connected to the earth terminal."
    kind: plug
    sha256: 874dc3da9dcb42e51de770156f02a0e0bf48e43ed82a12fdb5a80a4d14f46c6c
  - file: 02-product-flex-running-through-metal-that.jpg
    caption: "The lamp head unscrewed from the arm: the flex passes through a hole in the arm's metal
      end cap and a threaded metal tube."
    kind: product
    sha256: 79b55ef1291f80f0074969c431e09589c0095cbeceb4011dcbfe9f9855cd3369
  - file: 03-label-markings-that-are-not-true.jpg
    caption: "The rating label: 240V 50Hz, max E27 60W, T1013, with the CE and Class II (double
      insulated) symbols."
    kind: label
    sha256: c36e294a90aa64e1d8f66437ec54727fd9bdd184572d67413f47593e30c80fd1
  - file: 04-product-the-whole-product.jpg
    caption: The whole lamp, with the plug top opened.
    kind: product
    sha256: 26ef4908e6e4a794aa721d71d5edf780ecf62e6b486ac21e38ce0172a475a99e
  - file: 05-flex-entering-base.jpg
    caption: "Where the flex enters the base: a plastic bush in the end cap, which doesn't grip the flex."
    kind: product
    sha256: 5fd53879eaae3d87eb4f70f634217f0c35c05e58efc594bd3063a71516ca60f6
  - file: 06-flex-at-base-before-pull.jpg
    caption: The flex between the base and the inline switch, before a gentle pull.
    kind: product
    sha256: 058a0d4a2d7d71ccd7b31fa598f92626f6b08797b287d4311c2533553c4b8f6b
  - file: 07-flex-at-base-after-pull.jpg
    caption: The same flex after a gentle pull. More of it has slid out of the base.
    kind: product
    sha256: c2ad86f21239bee9f15ae1d124eea9557033cd75b0dab4456efade4eb63697c2
  - file: 08-arm-end-no-bush.jpg
    caption: "Where the flex leaves the metal arm for the lamp head, with the head unscrewed: a bare
      metal hole with no bush."
    kind: product
    sha256: 8d98b4f0d149418c943f0b0fde2e3c736b663aaa81f569585a9ddd4d2140bb77
  - file: 09-lampholder.jpg
    caption: "The lamp head unscrewed: the E27 lampholder is plastic."
    kind: product
    sha256: 79fdbd9eac9af1d9db1719410523e5311dadc2162b5c950887a9f56219fc4616
  - file: 10-head-unscrewed-by-hand.jpg
    caption: The lamp head being unscrewed from the arm by hand, with no tools.
    kind: product
    sha256: 05b429cecba3fbcff092230652a4e002e183e01f0f6e63b761eb813bd3532ec5
findings:
  - hazard: cable-abrasion-risk
    description: >-
      The rating label carries the Class II (double insulated) symbol, and the flex is sheathed.
      Where the flex leaves the metal arm for the lamp head, it passes through a bare metal hole and
      a threaded metal tube, with no plastic or rubber bush. The lamp head unscrews from the arm by
      hand.
    photos:
      - 08-arm-end-no-bush.jpg
      - 02-product-flex-running-through-metal-that.jpg
      - 10-head-unscrewed-by-hand.jpg
      - 03-label-markings-that-are-not-true.jpg
  - hazard: no-cord-anchorage
    description: >-
      The flex enters the base through a plastic bush that doesn't grip it. A gentle pull slides the
      flex out of the base.
    photos:
      - 05-flex-entering-base.jpg
      - 06-flex-at-base-before-pull.jpg
      - 07-flex-at-base-after-pull.jpg
  - hazard: suspect-conformity-marking
    description: The rating label carries the CE mark.
    photos:
      - 03-label-markings-that-are-not-true.jpg
actions:
  - date: 2026-12-05
    to: marketplace
    organisation: Amazon Marketplace
    outcome: declined
    quote: >-
      We have concluded our investigation in the reported issue. We will not immediately alter or
      remove the reported content/product based on the information you have provided. We will
      continue monitoring safety signals for the reported content/product and reserve taking further
      actions.
    note: Amazon replied on 2026-12-06.
  - date: 2026-12-07
    to: marketplace
    organisation: Amazon Marketplace
    outcome: pending
    quote: >-
      We have opened an investigation and need to contact the seller for relevant information.
      Depending on the outcome of the investigation we may alter or remove the reported
      content/product until the potential defects have been rectified.
    note: A second report. Amazon replied on 2026-12-08.
---

I bought the lamp on 2026-12-01 and checked it unplugged.

The rating label carries the Class II (double insulated) symbol. In the plug top, the flex has two
cores (brown and blue) and nothing is connected to the earth terminal. With a multimeter, I found
no continuity between the plug's earth pin and the metal body.

The lamp head unscrews from the arm by hand. With it unscrewed, the flex can be seen passing
through a bare metal hole in the arm and a threaded metal tube, with no bush. The flex is sheathed
all the way to the lampholder, which is plastic.

The flex enters the base through a plastic bush, which doesn't grip it: a gentle pull slides the
flex out of the base.
