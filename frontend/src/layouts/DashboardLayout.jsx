import { Outlet, NavLink, useNavigate } from "react-router-dom";
import {
    ShieldCheck,
    LayoutDashboard,
    FolderKanban,
    FileCode,
    GitCompareArrows,
    Users,
    History,
    Activity,
    Settings,
    LogOut,
    Bell,
    Search
} from "lucide-react";

import useAuthStore from "../store/authStore";

function DashboardLayout() {
    const navigate = useNavigate();
    const logout = useAuthStore((state) => state.logout);
    const user = useAuthStore((state) => state.user);

    const handleLogout = () => {
        logout();
        navigate("/login");
    };

    const navigation = [
        { name: "Overview", path: "/dashboard", icon: LayoutDashboard },
        { name: "Projects", path: "/projects", icon: FolderKanban },
        { name: "Specifications", path: "/specifications", icon: FileCode },
        { name: "Impact Analysis", path: "/analyses", icon: Activity },
        { name: "Comparisons", path: "/comparisons", icon: GitCompareArrows },
        { name: "Consumers", path: "/consumers", icon: Users },
        { name: "History", path: "/history", icon: History },
    ];

    return (
        <div className="dashboard-layout">

            <aside className="sidebar">

                <div className="sidebar-brand">
                    <div className="brand-icon">
                        <ShieldCheck size={25} />
                    </div>
                    <span>ContractGuard</span>
                </div>

                <div className="sidebar-section">
                    <p className="sidebar-label">WORKSPACE</p>

                    <nav className="sidebar-nav">
                        {navigation.map((item) => {
                            const Icon = item.icon;

                            return (
                                <NavLink
                                    key={item.name}
                                    to={item.path}
                                    className={({ isActive }) =>
                                        `nav-item ${isActive ? "active" : ""}`
                                    }
                                >
                                    <Icon size={19} />
                                    <span>{item.name}</span>
                                </NavLink>
                            );
                        })}
                    </nav>
                </div>

                <div className="sidebar-bottom">

                    <NavLink to="/settings" className="nav-item">
                        <Settings size={19} />
                        <span>Settings</span>
                    </NavLink>

                    <button className="logout-btn" onClick={handleLogout}>
                        <LogOut size={19} />
                        <span>Logout</span>
                    </button>

                </div>

                <div className="sidebar-user">
                    <div className="user-avatar">
                        {user?.name?.charAt(0)?.toUpperCase() || "U"}
                    </div>

                    <div className="user-info">
                        <h4>{user?.name || "User"}</h4>
                        <p>{user?.email || "Account"}</p>
                    </div>
                </div>

            </aside>

            <main className="dashboard-main">

                <header className="topbar">

                    <div className="topbar-search">
                        <Search size={18} />
                        <input
                            type="text"
                            placeholder="Search anything..."
                        />
                    </div>

                    <div className="topbar-actions">
                        <button className="icon-btn">
                            <Bell size={20} />
                            <span className="notification-dot"></span>
                        </button>

                        <div className="topbar-avatar">
                            {user?.name?.charAt(0)?.toUpperCase() || "U"}
                        </div>
                    </div>

                </header>

                <div className="dashboard-content">
                    <Outlet />
                </div>

            </main>

        </div>
    );
}

export default DashboardLayout;