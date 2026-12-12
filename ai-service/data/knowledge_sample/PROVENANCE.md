# knowledge_sample (v1)

Synthetic MediCore SOP and policy documents written for this project. They contain no real people, patients or organisations. The source of truth is `backend/knowledge/`; this folder holds a copy for the Python batch pipeline, plus two defective inputs that test validation:

- `zz-duplicate-refund-policy.md`: an exact duplicate of `billing-refund-policy.md`. It should be reported as a duplicate, not embedded.
- `zz-empty-draft.md`: empty after normalisation. It should be reported as invalid.

Licence: same as the repository.
