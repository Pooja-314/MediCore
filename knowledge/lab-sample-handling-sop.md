---
slug: lab-sample-handling-sop
title: Laboratory Sample Collection and Handling SOP
roles: [LAB_TECHNICIAN, NURSE, DOCTOR, ADMIN]
source: MediCore Laboratory SOP LAB-04 (synthetic)
---
# Laboratory Sample Handling SOP

Every sample tube must be labelled at the point of collection with two patient identifiers: the patient's full name and the MRN.

Samples without two matching identifiers are rejected and the lab order stays in the ORDERED state until a new sample is collected.

Routine samples must reach the laboratory within 2 hours of collection. STAT samples are hand-delivered within 30 minutes and processed first.

The laboratory technician records sample collection in the system, which moves the order to SAMPLE_COLLECTED, and then to IN_PROGRESS when analysis starts.

Results can only be entered against the order whose patient matches; the system rejects results submitted for a different patient.
