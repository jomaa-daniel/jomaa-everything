# Prototype board

`prototype-board.json` describes a through-hole board with independent solder points. The starter
drawing routes one PWM net to three standard four-pin fan connectors, with an independent tach line
and 3V3 pull-up per fan. The fan power input goes directly to the fan connectors. The buck powers the
Pico via VSYS. The starter GPIO assignments describe the layout. A Pico image with fan control
currently reads one tach input.

The parts palette uses Pico Debug’s component names. Drag a module by its label onto the hole grid
or outside the board outline. Connections follow the part. An external device has schematic
terminal positions. The external USB-C PD supply shows its USB-C receptacle. Generic module
footprints are pin layouts.

Select a jumper in the wiring list to set its label, color, and supply or ground voltage. The
wire lengths CSV includes those properties, estimates routes on the board and marks external
leads for measurement at the installed location.

The Pico outline follows the [Raspberry Pi Pico mechanical drawing](https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf#page=7).
The sensor outline and header follow the original [Adafruit MCP9808 #1782 fabrication drawing and CAD files](https://learn.adafruit.com/adafruit-mcp9808-precision-i2c-temperature-sensor-guide/downloads).
The [NF-P12 redux-1700 PWM fan specifications](https://www.quietpc.com/nf-p12-redux-1700-pwm) describe
the external fan's enclosure.

| Setting                               | Meaning                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------ |
| `grid`                                | Geometry of the solder board.                                                        |
| `grid.columns`                        | Through-hole columns.                                                                |
| `grid.rows`                           | Through-hole rows.                                                                   |
| `grid.contactsPerEdge`                | Number of centered large contacts at each short edge.                                |
| `grid.pitchMillimeters`               | Distance between through-hole centers.                                               |
| `grid.widthMillimeters`               | Physical width of the board across its short edge.                                   |
| `grid.heightMillimeters`              | Physical length of the board from one short edge to the other.                       |
| `wireLengths`                         | Rules for the wire lengths export.                                                   |
| `wireLengths.allowanceMillimeters`    | Total added to each drawn on-board route for termination and slack.                  |
| `wireLengths.cutIncrementMillimeters` | Round up the cut estimate to a multiple of this length.                              |
| `footprints`                          | Parts in the editor's library.                                                       |
| `footprints.pico`                     | Pico through-hole footprint, using the hub's Pico header pinout.                     |
| `footprints.buck`                     | Buck module footprint.                                                               |
| `footprints.sensor`                   | Original Adafruit MCP9808 #1782 footprint.                                           |
| `footprints.pullUp`                   | Through-hole tach pull-up resistor footprint.                                        |
| `externalDevices.supply`              | Schematic terminals of an off-board power supply.                                    |
| `externalDevices.pd`                  | Receptacle of an external USB-C PD supply.                                           |
| `footprints.boost`                    | Generic boost converter module footprint.                                            |
| `footprints.switch`                   | Generic two-terminal slide switch footprint.                                         |
| `footprints.button`                   | Generic normally open momentary switch footprint.                                    |
| `footprints.oled`                     | Generic I²C OLED module footprint.                                                   |
| `footprints.pot`                      | Generic potentiometer footprint.                                                     |
| `footprints.encoder`                  | Generic rotary encoder module footprint.                                             |
| `externalDevices.strip`               | Schematic terminals of an off-board WS2815 strip.                                    |
| `externalDevices.fan`                 | Schematic terminals of an off-board four-pin fan.                                    |
| `externalDevices`                     | Devices with a schematic symbol and no through-hole mounting footprint.              |
| `label`                               | Display name of a footprint or terminal.                                             |
| `mark`                                | Text printed on a component in the board view.                                       |
| `width`                               | Footprint width in hole columns.                                                     |
| `bodyMillimeters`                     | Board outline width and length from the part’s mechanical drawing.                   |
| `bodyCenterOffsetMillimeters`         | Board outline center offset from the center of the footprint's hole grid.            |
| `height`                              | Footprint height in hole rows.                                                       |
| `pins`                                | Module terminals. The Pico uses its header pinout.                                   |
| `id`                                  | Stable terminal identifier within a footprint.                                       |
| `x`                                   | Terminal column offset from the footprint's origin.                                  |
| `y`                                   | Terminal row offset from the footprint's origin.                                     |
| `starter`                             | Initial placement and signal assignments. Coordinates are zero-based column and row. |
| `starter.pico`                        | Pico origin.                                                                         |
| `starter.buck`                        | Buck origin.                                                                         |
| `starter.sensor`                      | Temperature sensor origin and clockwise quarter turns.                               |
| `starter.pullUps`                     | Pull-up origins in fan connector order.                                              |
| `starter.pwmJunction`                 | Hole where the common PWM net branches to the fan outputs.                           |
| `starter.pwmGpio`                     | Pico GPIO driving the shared PWM net.                                                |
| `starter.tachGpios`                   | Independent Pico inputs in fan connector order.                                      |
| `starter.sensorGpios`                 | Pico SDA and SCL pins in that order.                                                 |
| `starter.inputContacts`               | Top contacts for buck input positive and ground, in that order.                      |
| `starter.fanSupplyContacts`           | Top contacts for fan supply positive and ground, in that order.                      |
