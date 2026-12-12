import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PatientForm, patientSchema } from "@/features/patients/PatientForm";
import { appointmentSchema } from "@/features/appointments/AppointmentForm";
import { invoiceSchema } from "@/features/billing/InvoiceForm";

describe("PatientForm", () => {
  it("blocks submission and shows validation errors for missing fields", async () => {
    const onSubmit = vi.fn();
    render(<PatientForm onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("button", { name: /save patient/i }));
    expect(await screen.findByText("First name is required")).toBeInTheDocument();
    expect(screen.getByText("Last name is required")).toBeInTheDocument();
    expect(screen.getByText("Select a gender")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits valid data", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<PatientForm onSubmit={onSubmit} />);
    await userEvent.type(screen.getByLabelText("First name *"), "Asha");
    await userEvent.type(screen.getByLabelText("Last name *"), "Verma");
    await userEvent.type(screen.getByLabelText("Date of birth *"), "1990-04-12");
    await userEvent.selectOptions(screen.getByLabelText("Gender *"), "FEMALE");
    await userEvent.click(screen.getByRole("button", { name: /save patient/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ firstName: "Asha", lastName: "Verma", gender: "FEMALE" });
  });

  it("shows server errors returned by the API", async () => {
    render(<PatientForm onSubmit={() => Promise.reject(new Error("A record with these unique values already exists"))} initial={{ firstName: "A", lastName: "B", dateOfBirth: "1990-01-01", gender: "MALE" }} />);
    await userEvent.click(screen.getByRole("button", { name: /save patient/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
  });
});

describe("schemas", () => {
  it("rejects future date of birth and bad phone", () => {
    const r = patientSchema.safeParse({ firstName: "A", lastName: "B", dateOfBirth: "2999-01-01", gender: "MALE", phone: "abc" });
    expect(r.success).toBe(false);
  });
  it("requires a selected slot when booking", () => {
    const r = appointmentSchema.safeParse({ patientId: crypto.randomUUID(), departmentId: crypto.randomUUID(), doctorId: crypto.randomUUID(), date: "2030-01-01", slot: "" });
    expect(r.success).toBe(false);
  });
  it("requires at least one valid invoice line", () => {
    expect(invoiceSchema.safeParse({ patientId: crypto.randomUUID(), taxRate: 0, items: [] }).success).toBe(false);
    expect(invoiceSchema.safeParse({ patientId: crypto.randomUUID(), taxRate: 5, items: [{ description: "X-ray", quantity: 1, unitPrice: -5 }] }).success).toBe(false);
    expect(invoiceSchema.safeParse({ patientId: crypto.randomUUID(), taxRate: 5, items: [{ description: "X-ray", quantity: 1, unitPrice: 800 }] }).success).toBe(true);
  });
});
