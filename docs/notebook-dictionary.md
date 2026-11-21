# AI Notebook dictionary, first edition

Agreed with the user on 2026-11-21 (decision 24). This is the content of the library's `AI Notebook dictionary · v1` note. [install.md](install.md#ai-notebook) describes its format: a six-column table with the columns name, category, unit, type, allowed values and description. The dictionary grows over time. The user decided to leave optional fields out of this edition, namely tuning range, power stability, cooling, supercontinuum spectral range and HHG harmonic order.

## Units

- Every number is stored in an SI base unit, with no per-field exception: time in `s`, energy in `J`, power in `W`, frequency in `Hz` and length in `m`, which covers wavelengths and bandwidths too.
- Cells may use one of the prefixes f, p, n, µ (also μ or u), m, k, M or G with the field's unit, for example `8 ns`, `350 fs`, `1030 nm`, `300 mW` or `80 MHz`. The program converts cells to the base unit for queries and plots and keeps the written text in the note. A cell that uses a different quantity, such as `5 W` in a time field, is invalid.
- Prefixes do not apply to fields whose unit is `%`, `at.%` or `dB/m`, or to dimensionless fields with no unit.
- The description column gives the usual written form so that AI writers and readers stay consistent: Q-switched pulses in ns, mode-locked pulses in fs or ps, wavelengths in nm, core diameters in µm, crystal lengths in mm.
- Enum fields take one value. `other` covers a case outside the list, and the result's Basis row describes it.

## Fields

| name | category | unit | type | allowed values | description |
| --- | --- | --- | --- | --- | --- |
| operation mode | laser output | | enum | CW \| Q-switched \| mode-locked \| gain-switched \| other | Temporal operation of the laser |
| architecture | laser output | | enum | oscillator \| MOPA \| CPA \| regenerative amplifier \| other | Oscillator or amplifier system |
| pulse mechanism | laser output | | text | | Mode-locking or Q-switching method, e.g. SESAM, Kerr lens, NPE, NALM, AO, EO |
| center wavelength | laser output | m | number | | Usually written in nm |
| spectral bandwidth | laser output | m | number | | FWHM, usually written in nm |
| average power | laser output | W | number | | Usually written in W or mW |
| pulse energy | laser output | J | number | | Usually written in µJ or mJ |
| pulse duration | laser output | s | number | | FWHM; Q-switched usually in ns, mode-locked in fs or ps |
| repetition rate | laser output | Hz | number | | Usually written in kHz or MHz |
| peak power | laser output | W | number | | Usually written in kW, MW or GW |
| slope efficiency | laser output | % | number | | State the pump power basis in Basis |
| optical efficiency | laser output | % | number | | Optical-to-optical; state the basis in Basis |
| threshold power | laser output | W | number | | Pump power at lasing threshold |
| beam quality M2 | laser output | | number | | M² factor, dimensionless |
| polarization | laser output | | enum | linear \| random \| other | Output polarization |
| pump source | pump | | enum | diode laser \| fiber laser \| solid-state laser \| Ti:sapphire \| flashlamp \| other | Type of pump source |
| pump scheme | pump | | enum | end \| side \| core \| cladding \| other | Pumping geometry |
| pump wavelength | pump | m | number | | Usually written in nm |
| max pump power | pump | W | number | | Maximum launched or incident pump power |
| absorbed pump power | pump | W | number | | Absorbed pump power at the reported result |
| solid geometry | solid-state gain medium | | enum | bulk \| thin disk \| slab \| waveguide \| other | Fibre lasers use the fiber gain medium category |
| solid material type | solid-state gain medium | | enum | crystal \| ceramic \| glass \| other | Material form of the gain medium |
| solid gain medium | solid-state gain medium | | text | | Full name, e.g. Yb:YAG, Nd:YAG, Yb:CALGO |
| solid dopant | solid-state gain medium | | enum | Yb \| Nd \| Er \| Tm \| Ho \| Cr \| Ti \| Pr \| other | Active ion |
| solid host | solid-state gain medium | | text | | Host material, e.g. YAG, CALGO |
| solid doping | solid-state gain medium | at.% | number | | Dopant concentration |
| solid length | solid-state gain medium | m | number | | Gain medium length, usually written in mm |
| solid cross section | solid-state gain medium | | text | | Aperture or diameter, e.g. 3×3 mm, Ø5 mm |
| fiber dopant | fiber gain medium | | enum | Yb \| Er \| Tm \| Ho \| Nd \| other | Active ion |
| fiber glass | fiber gain medium | | enum | silica \| phosphate \| fluoride \| tellurite \| other | Glass host |
| fiber type | fiber gain medium | | enum | single-clad \| double-clad \| photonic crystal \| LMA \| other | Fibre design |
| fiber PM | fiber gain medium | | enum | yes \| no | Polarization-maintaining |
| fiber doping | fiber gain medium | at.% | number | | Dopant concentration |
| fiber core diameter | fiber gain medium | m | number | | Usually written in µm |
| fiber cladding diameter | fiber gain medium | m | number | | Usually written in µm |
| fiber length | fiber gain medium | m | number | | Gain fibre length |
| fiber cladding absorption | fiber gain medium | dB/m | number | | State the measurement wavelength in Basis |
| nl process | nonlinear conversion | | enum | SHG \| THG \| SFG \| DFG \| OPO \| OPA \| supercontinuum \| HHG \| Raman \| other | Nonlinear process |
| nl phase matching | nonlinear conversion | | enum | type I \| type II \| QPM \| other | Phase-matching scheme |
| nl crystal | nonlinear conversion | | text | | e.g. BBO, LBO, KTP, PPLN |
| nl crystal length | nonlinear conversion | m | number | | Usually written in mm |
| nl input wavelength | nonlinear conversion | m | number | | Usually written in nm |
| nl output wavelength | nonlinear conversion | m | number | | Usually written in nm |
| nl conversion efficiency | nonlinear conversion | % | number | | State the input basis in Basis |
| nl output power | nonlinear conversion | W | number | | Power of the converted beam |
| nl output energy | nonlinear conversion | J | number | | Pulse energy of the converted beam |
