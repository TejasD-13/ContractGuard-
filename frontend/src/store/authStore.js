import { create } from "zustand";

const storedToken = localStorage.getItem("token");

const useAuthStore = create((set) => ({
    user: null,
    token: storedToken,
    isAuthenticated: !!storedToken,
    isAuthLoading: !!storedToken,

    setAuth: (user, token) => {
        localStorage.setItem("token", token);

        set({
            user,
            token,
            isAuthenticated: true,
            isAuthLoading: false
        });
    },

    setUser: (user) => {
        set({
            user,
            isAuthenticated: true,
            isAuthLoading: false
        });
    },

    setAuthLoading: (loading) => {
        set({ isAuthLoading: loading });
    },

    logout: () => {
        localStorage.removeItem("token");

        set({
            user: null,
            token: null,
            isAuthenticated: false,
            isAuthLoading: false
        });
    }
}));

export default useAuthStore;