# Prototype board

`prototype-board.json` describes a through-hole board with independent solder points. The starter
drawing routes one PWM net to three standard four-pin fan connectors, with an independent tach line
and 3V3 pull-up per fan. The fan power input goes directly to the fan connectors. The buck powers the
Pico via VSYS. The starter GPIO assignments describe the layout. A Pico image with fan control
currently reads one tach input.

| Setting                     | Meaning                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `grid`                      | Geometry of the solder board.                                                        |
| `grid.columns`              | Through-hole columns.                                                                |
| `grid.rows`                 | Through-hole rows.                                                                   |
| `grid.contactsPerEdge`      | Number of centered large contacts at each short edge.                                |
| `grid.pitchMillimeters`     | Distance between through-hole centers.                                               |
| `footprints`                | Parts in the editor's library. The buck and sensor are generic modules.              |
| `footprints.pico`           | Pico through-hole footprint, using the hub's Pico header pinout.                     |
| `footprints.buck`           | Buck module footprint.                                                               |
| `footprints.sensor`         | I²C temperature module footprint.                                                    |
| `footprints.pullUp`         | Through-hole tach pull-up resistor footprint.                                        |
| `label`                     | Display name of a footprint or terminal.                                             |
| `mark`                      | Text printed on a component in the board view.                                       |
| `width`                     | Footprint width in hole columns.                                                     |
| `height`                    | Footprint height in hole rows.                                                       |
| `pins`                      | Module terminals. The Pico uses its header pinout.                                   |
| `id`                        | Stable terminal identifier within a footprint.                                       |
| `x`                         | Terminal column offset from the footprint's origin.                                  |
| `y`                         | Terminal row offset from the footprint's origin.                                     |
| `starter`                   | Initial placement and signal assignments. Coordinates are zero-based column and row. |
| `starter.pico`              | Pico origin.                                                                         |
| `starter.buck`              | Buck origin.                                                                         |
| `starter.sensor`            | Temperature sensor origin.                                                           |
| `starter.pullUps`           | Pull-up origins in fan connector order.                                              |
| `starter.pwmJunction`       | Hole where the common PWM net branches to the fan outputs.                           |
| `starter.pwmGpio`           | Pico GPIO driving the shared PWM net.                                                |
| `starter.tachGpios`         | Independent Pico inputs in fan connector order.                                      |
| `starter.sensorGpios`       | Pico SDA and SCL pins in that order.                                                 |
| `starter.inputContacts`     | Top contacts for buck input positive and ground, in that order.                      |
| `starter.fanSupplyContacts` | Top contacts for fan supply positive and ground, in that order.                      |
