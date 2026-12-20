import { useEffect } from "react";

import {
    BrowserRouter,
    Routes,
    Route,
    Navigate
} from "react-router-dom";

import Login from "./pages/auth/Login";
import Register from "./pages/auth/Register";
import Dashboard from "./pages/dashboard/Dashboard";
import NotFound from "./pages/NotFound";

import DashboardLayout from "./layouts/DashboardLayout";

import useAuthStore from "./store/authStore";
import { getCurrentUser } from "./services/authService";

import Projects from "./pages/Projects/Projects.jsx";
import ProjectDetails from "./pages/Projects/ProjectDetails.jsx";
import Comparisons from "./pages/comparison/Comparisons.jsx";
import ComparisonDetails from "./pages/comparison/ComparisonDetails.jsx";
import ComparisonHistory from "./pages/comparison/ComparisonHistory.jsx";
import Consumers from "./pages/consumers/Consumers.jsx";
import Specifications from "./pages/specifications/Specifications.jsx";
import Settings from "./pages/settings/Settings.jsx";
import AnalysisHub from "./pages/analysis/AnalysisHub.jsx";
import ProjectAnalyses from "./pages/analysis/ProjectAnalyses.jsx";
import AnalysisReport from "./pages/analysis/AnalysisReport.jsx";

function ProtectedRoute({ children }) {
    const isAuthenticated = useAuthStore(
        (state) => state.isAuthenticated
    );

    const isAuthLoading = useAuthStore(
        (state) => state.isAuthLoading
    );

    if (isAuthLoading) {
        return <div>Restoring session...</div>;
    }

    return isAuthenticated
        ? children
        : <Navigate to="/login" replace />;
}

function App() {
    const token = useAuthStore((state) => state.token);
    const setUser = useAuthStore((state) => state.setUser);
    const logout = useAuthStore((state) => state.logout);
    const setAuthLoading = useAuthStore(
        (state) => state.setAuthLoading
    );

    useEffect(() => {
        const restoreSession = async () => {
            if (!token) {
                setAuthLoading(false);
                return;
            }

            try {
                const response = await getCurrentUser();

                if (!response.success || !response.user) {
                    throw new Error("Unable to restore user session");
                }

                setUser(response.user);
            } catch (error) {
                console.error("Session restoration failed:", error);
                logout();
            }
        };

        restoreSession();
    }, [token, setUser, logout, setAuthLoading]);

    return (
        <BrowserRouter>
            <Routes>

                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Register />} />

                <Route
                    element={
                        <ProtectedRoute>
                            <DashboardLayout />
                        </ProtectedRoute>
                    }
                >
                    <Route path="/dashboard" element={<Dashboard />} />
                    <Route path="/projects" element={<Projects />} />

                    <Route
                        path="/projects/:projectId"
                        element={<ProjectDetails />}
                    />

                    <Route path="/analyses" element={<AnalysisHub />} />

                    <Route
                        path="/projects/:projectId/analyses"
                        element={<ProjectAnalyses />}
                    />

                    <Route
                        path="/projects/:projectId/analyses/:analysisId"
                        element={<AnalysisReport />}
                    />

                    <Route path="/comparisons" element={<Comparisons />} />

                    <Route
                        path="/projects/:projectId/comparisons/:comparisonId"
                        element={<ComparisonDetails />}
                    />

                    <Route path="/history" element={<ComparisonHistory />} />

                    <Route path="/consumers" element={<Consumers />} />

                    <Route
                        path="/specifications"
                        element={<Specifications />}
                    />

                    <Route path="/settings" element={<Settings />} />
                </Route>

                <Route
                    path="/"
                    element={<Navigate to="/dashboard" replace />}
                />

                <Route path="*" element={<NotFound />} />

            </Routes>
        </BrowserRouter>
    );
}

export default App;