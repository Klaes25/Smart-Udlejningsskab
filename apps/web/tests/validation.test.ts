import { describe, expect, it } from "vitest";
import { acceptOrigin, authorizeAdmin } from "../lib/access";
import { equipmentFilter, equipmentInput, idInput, newAdminInput, newBorrowerInput } from "../lib/validation";

const input = { name: " Bordmultimeter ", description: "", category: " Måleudstyr ", serialNumber: " ", status: "available" };

describe("servervalidering og adgang", () => {
  it("normaliserer tekst og blankt serienummer", () => {
    expect(equipmentInput.parse(input)).toEqual({ ...input, name: "Bordmultimeter", category: "Måleudstyr", serialNumber: null });
  });
  it("afviser ugyldig status, navn og UUID", () => {
    expect(equipmentInput.safeParse({ ...input, status: "on-loan" }).success).toBe(false);
    expect(equipmentInput.safeParse({ ...input, name: " " }).success).toBe(false);
    expect(idInput.safeParse("not-a-uuid").success).toBe(false);
  });
  it.each([2, 3, 128, 129])("validerer en ny adgangskode på %i tegn for begge kontotyper", (length) => {
    const credentials = { name: "Navn", email: "konto@example.test", password: "x".repeat(length) };
    for (const schema of [newAdminInput, newBorrowerInput]) {
      expect(schema.safeParse(credentials).success).toBe(length >= 3 && length <= 128);
    }
  });
  it("håndterer ugyldige og gentagne søgeparametre", () => {
    expect(equipmentFilter.parse({ q: ["a", "b"], status: "andet" })).toEqual({ q: undefined, status: undefined });
  });
  it("afviser anonyme brugere, lånere og fremmede origins", () => {
    expect(() => authorizeAdmin(null)).toThrow();
    expect(() => authorizeAdmin({ id: "id", role: "borrower" })).toThrow();
    expect(authorizeAdmin({ id: "id", role: "admin" })).toEqual({ id: "id", role: "admin" });
    expect(acceptOrigin(null, "http://127.0.0.1:3000")).toBe(false);
    expect(acceptOrigin("https://other.example", "http://127.0.0.1:3000")).toBe(false);
    expect(acceptOrigin("http://127.0.0.1:3000", "http://127.0.0.1:3000")).toBe(true);
  });
});
