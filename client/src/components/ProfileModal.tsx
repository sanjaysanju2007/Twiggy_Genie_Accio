import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { api } from "../lib/api";
import { ALL_ALLERGENS, type Diet, type UserProfile } from "../types/api";

interface ProfileModalProps {
  user: UserProfile;
  onClose: () => void;
  onSaved: (user: UserProfile) => void;
}

export function ProfileModal({ user, onClose, onSaved }: ProfileModalProps) {
  const [name, setName] = useState(user.name);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [city, setCity] = useState(user.city);
  const [budget, setBudget] = useState(user.budget !== null ? String(user.budget) : "");
  const [address, setAddress] = useState(user.default_address ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateProfile({
        name: name.trim(),
        diet,
        allergens,
        city: city.trim(),
        budget: budget.trim() ? Number(budget) : null,
        default_address: address.trim() || null,
      });
      onSaved(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3>Your Dietary &amp; Delivery Profile</h3>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {error && <div className="alert alert-red">{error}</div>}

        <form onSubmit={handleSave}>
          <div className="field">
            <label htmlFor="prof-name">Name</label>
            <input
              id="prof-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="prof-diet">Diet</label>
              <select
                id="prof-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
              >
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-Veg</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="prof-city">City</label>
              <input
                id="prof-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="prof-budget">Preferred Budget (₹)</label>
              <input
                id="prof-budget"
                type="number"
                min={50}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="No budget preference"
              />
            </div>
            <div className="field">
              <label htmlFor="prof-addr">Delivery Address</label>
              <input
                id="prof-addr"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Street, Area, City"
              />
            </div>
          </div>

          <div className="field">
            <label>Restricted Allergens</label>
            <div className="chip-grid">
              {ALL_ALLERGENS.map((item) => (
                <button
                  type="button"
                  key={item}
                  className={`chip-toggle ${allergens.includes(item) ? "selected" : ""}`}
                  onClick={() => toggleAllergen(item)}
                >
                  {item.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save Profile"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
