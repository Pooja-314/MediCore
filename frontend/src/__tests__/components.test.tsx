import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Badge, DataTable, EmptyState, ErrorState, Pagination } from "@/components/ui";

describe("UI components", () => {
  it("renders status badges with readable labels", () => {
    render(<Badge>CHECKED_IN</Badge>);
    expect(screen.getByText("CHECKED IN")).toBeInTheDocument();
  });

  it("shows an empty state when the table has no rows", () => {
    render(<DataTable rows={[]} columns={[{ header: "Name", cell: (r: any) => r.name }]} empty={<EmptyState title="No patients" />} />);
    expect(screen.getByText("No patients")).toBeInTheDocument();
  });

  it("renders rows and handles row clicks", async () => {
    const onClick = vi.fn();
    render(<DataTable rows={[{ id: "1", name: "Asha" }]} onRowClick={onClick} columns={[{ header: "Name", cell: (r: any) => r.name }]} />);
    await userEvent.click(screen.getByText("Asha"));
    expect(onClick).toHaveBeenCalledWith({ id: "1", name: "Asha" });
  });

  it("shows access denied for 403 errors and supports retry", () => {
    const retry = vi.fn();
    render(<ErrorState error={{ status: 403, message: "Not allowed" }} retry={retry} />);
    expect(screen.getByText("Access denied")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Retry"));
    expect(retry).toHaveBeenCalled();
  });

  it("paginates", () => {
    const onPage = vi.fn();
    render(<Pagination meta={{ page: 1, totalPages: 3, total: 50 }} onPage={onPage} />);
    fireEvent.click(screen.getByLabelText("Next page"));
    expect(onPage).toHaveBeenCalledWith(2);
    expect(screen.getByLabelText("Previous page")).toBeDisabled();
  });
});
