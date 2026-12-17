import { test } from "node:test";
import assert from "node:assert/strict";
import { adressePourVue, ONGLETS_ACTION, vueDepuisAdresse, vueParDefaut } from "./actionNavigation";

const BASE = "https://novanta.test/action";

test("ordre des onglets : Tâches, Décision, Suivi", () => {
  assert.deepEqual(ONGLETS_ACTION.map((o) => o.libelle), ["Tâches", "Décision", "Suivi"]);
});

test("onglet d'arrivée : Tâches si l'offre l'inclut, Suivi sinon (jamais un onglet non accessible)", () => {
  assert.equal(vueParDefaut(true), "taches");
  assert.equal(vueParDefaut(false), "suivi");
  assert.equal(vueDepuisAdresse("", true), "taches");
  assert.equal(vueDepuisAdresse("", false), "suivi");
});

test("adresses existantes et liens directs : ?vue= respecté, valeur inconnue ⇒ onglet par défaut", () => {
  assert.equal(vueDepuisAdresse("?vue=decision", true), "decision");
  assert.equal(vueDepuisAdresse("?vue=taches&tache=abc", true), "taches");
  assert.equal(vueDepuisAdresse("?vue=suivi", true), "suivi");
  assert.equal(vueDepuisAdresse("?vue=decision", false), "decision");
  assert.equal(vueDepuisAdresse("?vue=inconnue", true), "taches");
  assert.equal(vueDepuisAdresse("?vue=inconnue", false), "suivi");
});

test("adresse : l'onglet par défaut sans paramètre, les autres avec ; paramètres Tâches retirés hors Tâches", () => {
  assert.equal(adressePourVue(BASE, "taches", true), BASE);
  assert.equal(adressePourVue(BASE, "suivi", true), `${BASE}?vue=suivi`);
  assert.equal(adressePourVue(`${BASE}?vue=suivi`, "decision", true), `${BASE}?vue=decision`);
  assert.equal(adressePourVue(`${BASE}?vue=suivi`, "taches", true), BASE);
  assert.equal(adressePourVue(`${BASE}?affichage=gantt&tache=t1`, "decision", true), `${BASE}?vue=decision`);
  assert.equal(adressePourVue(`${BASE}?vue=decision`, "suivi", false), BASE);
  assert.equal(adressePourVue(BASE, "taches", false), `${BASE}?vue=taches`);
});

test("aller-retour : l'adresse produite redonne l'onglet choisi", () => {
  for (const autorise of [true, false])
    for (const { cle } of ONGLETS_ACTION) assert.equal(vueDepuisAdresse(new URL(adressePourVue(BASE, cle, autorise)).search, autorise), cle);
});
