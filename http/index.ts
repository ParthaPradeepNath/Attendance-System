import express from "express";
import {
    AddStudentSchema,
    AttendanceStartsSchema,
    CreateClassSchema,
    SignupSchema,
} from "./types";
import { AttendanceModel, ClassModel, UserModel } from "./models";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { authMiddleware, teacherRoleMiddleware } from "./middleware";
import mongoose from "mongoose";
import expressWs from "express-ws";

let activeSession: {
    classId: string;
    startedAt: Date;
    attendance: Record<string, string>;
    teacherId: string;
} | null = null;

const app = express();
expressWs(app);

let allWs: any[] = [];

app.ws("/ws", function (ws, req) {
    try {
        const token = req.query.token;
        const { userId, role } = jwt.verify(
            token,
            process.env.JWT_PASSWORD!,
        ) as JwtPayload;
        ws.user = {
            userId,
            role,
        };

        allWs.push(ws);

        ws.on("close", () => {
            allWs = allWs.filter((x) => x !== ws);
        });

        ws.on("message", async function (msg) {
            const message = msg.toString();
            let parsedData;
            try {
                parsedData = JSON.parse(message);
            } catch (e) {

            }

            if (!parsedData) {
                return;
            }


            if (!activeSession) {
                ws.send(
                    JSON.stringify({
                        event: "ERROR",
                        data: {
                            message: "No active attendance session",
                        },
                    }),
                );
                return;
            }
            switch (parsedData.type) {
                case "ATTENDANCE_MARKED":
                    if (
                        ws.user.role == "teacher" &&
                        ws.user.userId == activeSession?.teacherId
                    ) {
                        activeSession.attendance[parsedData.data.studentId] =
                            parsedData.data.status;
                        allWs.map((ws) =>
                            ws.send(
                                JSON.stringify({
                                    event: "ATTENDANCE_MARKED",
                                    data: {
                                        studentId: parsedData.data.studentId,
                                        status: parsedData.data.status,
                                    },
                                }),
                            ),
                        );
                    } else {
                        ws.send(
                            JSON.stringify({
                                event: "ERROR",
                                data: {
                                    message: "Forbidden, teacher event only",
                                },
                            }),
                        );
                    }
                    break;
                case "TODAY_SUMMARY":
                    if (
                        ws.user.role === "teacher" &&
                        ws.user.userId == activeSession?.teacherId
                    ) {
                        const classDb = await ClassModel.findOne({
                            _id: activeSession?.classId,
                        });

                        const total = classDb?.studentIds.length ?? 0;
                        const present = Object.keys(activeSession?.attendance || []).filter(
                            (x) => activeSession?.attendance[x] === "present",
                        ).length;
                        const absent = total - present;

                        allWs.map((ws) =>
                            ws.send(
                                JSON.stringify({
                                    event: "TODAY_SUMMARY",
                                    data: {
                                        present,
                                        absent,
                                        total,
                                    },
                                }),
                            ),
                        );
                    } else {
                        ws.send(
                            JSON.stringify({
                                event: "ERROR",
                                data: {
                                    message: "Forbidden, teacher event only",
                                },
                            }),
                        );
                    }
                    break;
                case "MY ATTENDANCE":
                    if (ws.user.role === "student") {
                        const status = activeSession?.attendance[ws.user.userId];
                        if (status) {
                            ws.send(
                                JSON.stringify({
                                    event: "MY_ATTENDANCE",
                                    data: {
                                        status: status,
                                    },
                                }),
                            );
                        } else {
                            ws.send(
                                JSON.stringify({
                                    event: "MY_ATTENDANCE",
                                    data: {
                                        status: "not yet updated",
                                    },
                                }),
                            );
                        }
                    } else {
                        ws.send(
                            JSON.stringify({
                                event: "ERROR",
                                data: {
                                    message: "Forbidden, student event only",
                                },
                            }),
                        );
                    }
                    break;
                case "DONE":
                    if (
                        ws.user.role === "teacher" &&
                        ws.user.userId === activeSession?.teacherId
                    ) {
                        const classDb = await ClassModel.findOne({
                            _id: activeSession?.classId,
                        });

                        const total = classDb?.studentIds.length ?? 0;
                        const present = Object.keys(activeSession?.attendance || []).filter(
                            (x) => activeSession?.attendance[x] === "present",
                        ).length;
                        const absent = total - present;

                        const promises =
                            classDb?.studentIds.map(async (studentId) => {
                                await AttendanceModel.create({
                                    studentId,
                                    status: Object.keys(activeSession?.attendance || []).find(
                                        (x) => x === studentId.toString(),
                                    )
                                        ? "present"
                                        : "absent",
                                });
                            }) || [];
                        await Promise.all(promises);
                        activeSession = null;
                        allWs.map((ws) =>
                            ws.send(
                                JSON.stringify({
                                    event: "DONE",
                                    data: {
                                        message: "Attendance persisted",
                                        present,
                                        absent,
                                        total,
                                    },
                                }),
                            ),
                        );
                    } else {
                        ws.send(
                            JSON.stringify({
                                event: "ERROR",
                                data: {
                                    message: "you are not a teacher",
                                },
                            }),
                        );
                    }
            }
            ws.user = {
                userId,
            };
            // console.log(msg)
        });
        // console.log('socket', req.headers["authorization"])
    } catch (e) {
        ws.send(
            JSON.stringify({
                event: "ERROR",
                data: {
                    message: "Unauthorized or invalid token",
                },
            }),
        );
    }
});

app.use(express.json());

app.post("/auth/signup", async (req, res) => {
    const { success, data } = SignupSchema.safeParse(req.body);
    if (!success) {
        res.json({
            success: false,
            error: "Invalid request schema",
        });
        return;
    }

    const user = await UserModel.findOne({
        email: data.email,
    });

    if (user) {
        res.status(400).json({
            success: false,
            error: "Email already exists",
        });
        return;
    }

    // TODO: Hash the password before saving to database
    const userDb = await UserModel.create({
        email: data.email,
        password: data.password,
        name: data.name,
    });

    res.status(201).json({
        success: true,
        data: {
            _id: userDb._id,
            name: userDb.name,
            email: userDb.email,
            password: userDb.password,
        },
    });
});

app.post("/auth/login", async (req, res) => {
    const { data, success } = SignupSchema.safeParse(req.body);

    if (!success) {
        res.status(400).json({
            success: false,
            error: "Invalid request schema",
        });
        return;
    }

    const userDB = await UserModel.findOne({
        email: data.email,
    });

    if (!userDB || userDB.password != data.password) {
        res.status(400).json({
            success: false,
            error: "Invalid email or password",
        });
        return;
    }

    const token = jwt.sign(
        {
            role: userDB.role,
            userId: userDB._id,
        },
        process.env.JWT_PASSWORD!,
    );

    res.json({
        success: true,
        data: {
            token,
        },
    });
});

app.get("/auth/me", async (req, res) => {
    const userDb = await UserModel.findOne({
        _id: req.userId,
    });

    if (!userDb) {
        res.status(400).json({
            message: "Control shouldn't reach here",
        });
        return;
    }

    res.json({
        success: true,
        data: {
            _id: userDb._id,
            name: userDb.name,
            email: userDb.email,
            role: userDb.role,
        },
    });
});

app.post("/class", authMiddleware, teacherRoleMiddleware, async (req, res) => {
    const { success, data } = CreateClassSchema.safeParse(req.body);

    if (!success) {
        res.status(400).json({
            success: false,
            error: "Invalid request schema",
        });
        return;
    }

    const classDb = await ClassModel.create({
        className: data.className,
        teacherId: req.userId,
        studentIds: [],
    });

    res.status(201).json({
        success: true,
        data: {
            _id: classDb._id,
            className: classDb.className,
            teacherId: classDb.teacherId,
            studentIds: [],
        },
    });
});

app.post(
    "/class/:id/add-student",
    authMiddleware,
    teacherRoleMiddleware,
    async (req, res) => {
        const { success, data } = AddStudentSchema.safeParse(req.body);

        if (!success) {
            res.status(400).json({
                success: false,
                error: "Invlalid request schema",
            });
            return;
        }

        const studentId = data.studentId;
        const classDb = await ClassModel.findOne({
            _id: req.params._id,
        });

        if (!classDb) {
            res.status(400).json({
                success: false,
                error: "Class not found",
            });
            return;
        }

        if (classDb.teacherId !== req.userId) {
            res.status(403).json({
                success: false,
                error: "Forbidden, not class teacher",
            });
            return;
        }

        const userDb = await UserModel.findOne({
            _id: studentId,
        });

        if (!userDb) {
            res.status(400).json({
                success: false,
                error: "Student not found",
            });
            return;
        }

        // TODO: Concurrency issues here
        classDb.studentIds.push(new mongoose.Types.ObjectId(studentId));
        await classDb.save();
        res.json({
            success: true,
            data: {
                _id: classDb?._id,
                className: classDb?.className,
                teacherId: classDb?.teacherId,
                studentIds: classDb?.studentIds,
            },
        });
    },
);

app.get("/class/:id", authMiddleware, async (req, res) => {
    const classDb = await ClassModel.findOne({
        _id: req.params.id,
    });
    if (!classDb) {
        res.status(400).json({
            success: false,
            error: "Class doesn't exist",
        });
        return;
    }

    // Note:  Populate students array with full user details
    if (
        classDb.teacherId === req.userId ||
        classDb.studentIds.map((x) => x.toString()).includes(req.userId!)
    ) {
        const students = UserModel.find({
            _id: classDb.studentIds,
        });

        res.json({
            success: true,
            data: {
                _id: classDb._id,
                className: classDb.className,
                teacherId: classDb.teacherId,
                students: (await students).map((s) => ({
                    _id: s._id,
                    name: s.name,
                    email: s.email,
                })),
            },
        });
    } else {
        res.status(400).json({
            success: false,
            error: "Forbidden",
        });
    }
});

app.get(
    "/students",
    authMiddleware,
    teacherRoleMiddleware,
    async (req, res) => {
        const users = await UserModel.find({
            role: "student",
        });
        res.json({
            success: true,
            data: users.map((u) => ({
                _id: u._id,
                name: u.name,
                email: u.email,
            })),
        });
    },
);

app.get("/class/:id/my-attendance", authMiddleware, async (req, res) => {
    const classId = req.params.id;
    const userId = req.userId;

    const attendance = await AttendanceModel.findOne({
        classId,
        studentId: userId,
    });

    if (attendance) {
        res.json({
            success: true,
            data: {
                classId: classId,
                status: "present",
            },
        });
    } else {
        res.json({
            success: true,
            data: {
                classId: classId,
                status: null,
            },
        });
    }
});

app.post(
    "/attendance/start",
    authMiddleware,
    teacherRoleMiddleware,
    async (req, res) => {
        const { success, data } = AttendanceStartsSchema.safeParse(req.body);

        if (!success) {
            res.status(400).json({
                success: false,
                error: "Invalid request schema",
            });
            return;
        }

        const classDb = await ClassModel.findOne({
            _id: data.classId,
        });

        if (!classDb || classDb.teacherId !== req.userId) {
            res.status(401).json({
                success: false,
                error: "Unauthorized, not class teacher",
            });
            return;
        }

        // So,here we have an in-memory variable which is shared among the two (HTTP & WS) servers so both of them need to run on the same processes which in same port otherwise it is hard to implement this which in case here the port is 3000
        activeSession = {
            classId: classDb._id.toString(),
            startedAt: new Date(),
            attendance: {},
            teacherId: classDb.teacherId,
        };

        res.json({
            success: true,
            data: {
                classId: classDb._id,
                startedAt: activeSession.startedAt,
            },
        });
    },
);

app.listen(3000, () => {
    console.log("Server is running on port 3000");
});
