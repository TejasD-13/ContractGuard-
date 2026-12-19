import { useState } from "react";
import { User, Mail, ShieldCheck, LogOut } from "lucide-react";
import { useNavigate } from "react-router-dom";

import useAuthStore from "../../store/authStore";

function Settings() {
    const navigate = useNavigate();

    const user = useAuthStore((state) => state.user);
    const logout = useAuthStore((state) => state.logout);

    const [showConfirmation, setShowConfirmation] = useState(false);

    const handleLogout = () => {
        logout();
        navigate("/login");
    };

    return (
        <div className="dashboard-page">

            <div className="page-heading">
                <div>
                    <p className="page-eyebrow">PREFERENCES</p>
                    <h1>Settings</h1>
                    <p className="page-description">
                        Manage your account information and security.
                    </p>
                </div>
            </div>

            {/* Account Information */}

            <section className="dashboard-panel">
                <div className="panel-heading">
                    <div>
                        <h2>Account Information</h2>
                        <p>Your registered account details.</p>
                    </div>
                </div>

                <div className="settings-info-list">

                    <div className="settings-info-item">
                        <div className="step-icon">
                            <User size={21} />
                        </div>

                        <div>
                            <h3>Full Name</h3>
                            <p>{user?.name || "Not available"}</p>
                        </div>
                    </div>

                    <div className="settings-info-item">
                        <div className="step-icon">
                            <Mail size={21} />
                        </div>

                        <div>
                            <h3>Email Address</h3>
                            <p>{user?.email || "Not available"}</p>
                        </div>
                    </div>

                    <div className="settings-info-item">
                        <div className="step-icon">
                            <ShieldCheck size={21} />
                        </div>

                        <div>
                            <h3>Account Status</h3>
                            <p>Authenticated</p>
                        </div>
                    </div>

                </div>
            </section>

            {/* Security */}

            <section className="dashboard-panel settings-section">
                <div className="panel-heading">
                    <div>
                        <h2>Security</h2>
                        <p>Manage your current session.</p>
                    </div>
                </div>

                <div className="settings-logout">
                    <div>
                        <h3>Sign out</h3>
                        <p>Sign out of your ContractGuard account.</p>
                    </div>

                    <button
                        className="logout-btn settings-logout-btn"
                        onClick={() => setShowConfirmation(true)}
                    >
                        <LogOut size={17} />
                        Logout
                    </button>
                </div>
            </section>

            {/* Logout Confirmation */}

            {showConfirmation && (
                <div className="modal-overlay">
                    <div className="modal">
                        <h2>Confirm Logout</h2>

                        <p>
                            Are you sure you want to sign out?
                        </p>

                        <div className="modal-actions">
                            <button
                                className="secondary-btn"
                                onClick={() => setShowConfirmation(false)}
                            >
                                Cancel
                            </button>

                            <button
                                className="primary-btn"
                                onClick={handleLogout}
                            >
                                Logout
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
}

export default Settings;