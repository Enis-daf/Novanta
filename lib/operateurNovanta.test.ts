import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { estOperateurNovanta, identifiantOperateur } from "./operateurNovanta";

const ID = "0b8c2f4e-1a2b-4c3d-8e9f-001122334455";
const env = (valeur: string | undefined) => ({ NOVANTA_OPERATEUR_USER_ID: valeur }) as unknown as NodeJS.ProcessEnv;

describe("opérateur Novanta", () => {
  test("UUID valide : reconnu, casse et espaces tolérés dans la variable", () => {
    assert.equal(identifiantOperateur(env(ID)), ID);
    assert.equal(identifiantOperateur(env(`  ${ID.toUpperCase()} `)), ID);
    assert.equal(estOperateurNovanta(ID, env(ID)), true);
  });

  test("fail-closed : absente, vide, mal formée ⇒ aucun opérateur", () => {
    for (const v of [undefined, "", " ", "null", "undefined", "*", "enis@example.com", `${ID},${ID}`, ID.replace(/-/g, "")]) {
      assert.equal(identifiantOperateur(env(v)), null, String(v));
      assert.equal(estOperateurNovanta(ID, env(v)), false, String(v));
    }
  });

  test("autre compte, identifiant absent : jamais opérateur", () => {
    assert.equal(estOperateurNovanta("aaaaaaaa-1111-4222-8333-444444444444", env(ID)), false);
    assert.equal(estOperateurNovanta(null, env(ID)), false);
    assert.equal(estOperateurNovanta(undefined, env(ID)), false);
    assert.equal(estOperateurNovanta("", env(ID)), false);
  });
});
