import { useState, type FormEvent } from "react";
import { Sparkles } from "lucide-react";
import { api } from "../lib/api";
import { ALL_ALLERGENS, type Diet, type UserProfile } from "../types/api";

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === "login") {
        const res = await api.login({ email, password });
        onAuthenticated(res.user);
      } else {
        const res = await api.signup({
          name,
          email,
          password,
          city,
          diet,
          allergens,
          budget: budget ? Number(budget) : null,
          default_address: address.trim() || null,
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="brand-row">
          <div className="brand-badge">
            <Sparkles size={20} />
          </div>
          <div>
            <h1 className="brand-title">Twiggy Genie</h1>
            <p className="brand-subtitle">AI food ordering powered by MCP &amp; Gemini</p>
          </div>
        </div>

        <div className="tabs-inline">
          <button
            type="button"
            className={`tab-btn ${mode === "login" ? "active" : ""}`}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`tab-btn ${mode === "signup" ? "active" : ""}`}
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
          >
            Create Account
          </button>
        </div>

        {error && <div className="alert alert-red">{error}</div>}

        <form onSubmit={handleSubmit}>
          {mode === "signup" && (
            <div className="field">
              <label htmlFor="auth-name">Full Name</label>
              <input
                id="auth-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav Sharma"
                required
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "signup" ? "Minimum 8 characters" : "Your password"}
              minLength={mode === "signup" ? 8 : 1}
              required
            />
          </div>

          {mode === "signup" && (
            <>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="auth-city">City</label>
                  <input
                    id="auth-city"
                    list="city-suggestions"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    required
                  />
                  <datalist id="city-suggestions">
                    <option value="Bengaluru" />
                    <option value="Mumbai" />
                    <option value="Delhi" />
                    <option value="Hyderabad" />
                    <option value="Pune" />
                    <option value="Chennai" />
                  </datalist>
                </div>

                <div className="field">
                  <label htmlFor="auth-diet">Diet Preference</label>
                  <select
                    id="auth-diet"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as Diet)}
                  >
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="auth-budget">Preferred Budget (₹)</label>
                  <input
                    id="auth-budget"
                    type="number"
                    min={50}
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    placeholder="500"
                  />
                </div>
                <div className="field">
                  <label htmlFor="auth-address">Delivery Address</label>
                  <input
                    id="auth-address"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="12 MG Road"
                  />
                </div>
              </div>

              <div className="field">
                <label>Allergens to strictly block</label>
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
            </>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={loading}
            style={{ marginTop: 8 }}
          >
            {loading ? "Please wait..." : mode === "login" ? "Sign In" : "Create Account & Start"}
          </button>
        </form>
      </div>
    </div>
  );
}
